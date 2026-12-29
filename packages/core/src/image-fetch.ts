import dns from "node:dns/promises";
import net from "node:net";
import { UnsupportedImageSourceError } from "./errors.js";
import { sniffImageType } from "./uploaded-image.js";

export interface ImageFetchResult {
  buffer: Buffer;
  contentType: string;
}

/** Supplier CDN hosts for AliExpress imports (subdomains allowed). */
export const ALLOWED_SUPPLIER_IMAGE_HOSTS = [
  "alicdn.com",
  "aliexpress-media.com",
  "aliexpress.com",
  "aliexpress.us",
] as const;

export const MAX_REMOTE_IMAGE_BYTES = 20 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 4;

function isPrivateIpv4(a: number, b: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function extractMappedIpv4(host: string): [number, number] | null {
  const dotted = host.match(/^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i);
  if (dotted) return [Number(dotted[1]), Number(dotted[2])];
  const hex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (hex) {
    const high = parseInt(hex[1], 16);
    return [(high >> 8) & 0xff, high & 0xff];
  }
  return null;
}

function isPrivateHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "::" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }

  // IPv6 private/link-local/unspecified & IPv4-mapped IPv6 ranges (dotted or hex)
  if (host.includes(":")) {
    const mapped = extractMappedIpv4(host);
    if (mapped) return isPrivateIpv4(mapped[0], mapped[1]);
    if (
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("fe80:") ||
      host.startsWith("fe9") ||
      host.startsWith("fea") ||
      host.startsWith("feb")
    ) {
      return true;
    }
    return false;
  }

  // IPv4 private/loopback/link-local ranges
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    return isPrivateIpv4(Number(ipv4[1]), Number(ipv4[2]));
  }

  return false;
}

async function assertResolvedHostIsPublic(rawUrl: string): Promise<void> {
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (isPrivateHostname(host)) {
    throw new UnsupportedImageSourceError("Image URL must be a public http/https address");
  }
  if (net.isIP(host) !== 0) return;
  let records: Array<{ address: string }>;
  try {
    records = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new UnsupportedImageSourceError("Could not resolve image host");
  }
  if (records.length === 0) {
    throw new UnsupportedImageSourceError("Could not resolve image host");
  }
  for (const record of records) {
    if (isPrivateHostname(record.address)) {
      throw new UnsupportedImageSourceError("Image URL resolves to a private network address");
    }
  }
}

/** True when `url` is an `https:` URL on an allowlisted AliExpress supplier CDN host. */
export function isAllowedSupplierImageUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  return ALLOWED_SUPPLIER_IMAGE_HOSTS.some(
    (allowed) => host === allowed || host.endsWith(`.${allowed}`)
  );
}

/** True when `url` is a public `http:` or `https:` URL (blocks loopback/private networks). */
export function isSafePublicImageUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (
    (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
    parsed.username ||
    parsed.password
  ) {
    return false;
  }
  return !isPrivateHostname(parsed.hostname);
}

/** Normalizes protocol-relative (`//...`) and `http:` URLs into `https:` if valid. */
export function normalizeImageUrl(rawUrl: string): string | null {
  if (typeof rawUrl !== "string") return null;
  let candidate = rawUrl.trim();
  if (!candidate) return null;
  if (candidate.startsWith("//")) candidate = `https:${candidate}`;
  if (!isSafePublicImageUrl(candidate)) return null;
  return candidate;
}

export function normalizeSupplierImageUrl(rawUrl: string): string | null {
  if (typeof rawUrl !== "string") return null;
  let candidate = rawUrl.trim();
  if (candidate.startsWith("//")) candidate = `https:${candidate}`;
  else if (/^http:\/\//i.test(candidate)) candidate = `https://${candidate.slice(7)}`;
  return isAllowedSupplierImageUrl(candidate) ? candidate : null;
}

async function readCapped(res: Response): Promise<Buffer> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_REMOTE_IMAGE_BYTES) {
    await res.body?.cancel().catch(() => undefined);
    throw new UnsupportedImageSourceError("Remote image exceeds the 20 MB limit");
  }
  if (!res.body) return Buffer.alloc(0);

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_REMOTE_IMAGE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new UnsupportedImageSourceError("Remote image exceeds the 20 MB limit");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export interface DownloadRemoteImageOptions {
  /** If true, restrict strictly to AliExpress CDN hosts. Defaults to false (any public http/https host). */
  supplierHostsOnly?: boolean;
}

/**
 * Safely fetches a remote image over HTTP(S) with SSRF private-IP checks,
 * redirect caps, timeouts, size caps, and magic-byte verification.
 */
export async function downloadRemoteImage(
  remoteUrl: string,
  options: DownloadRemoteImageOptions = {}
): Promise<ImageFetchResult> {
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  let url = remoteUrl.trim();
  if (url.startsWith("//")) url = `https:${url}`;

  for (let hop = 0; ; hop += 1) {
    const allowed = options.supplierHostsOnly
      ? isAllowedSupplierImageUrl(url)
      : isSafePublicImageUrl(url);
    if (!allowed) {
      throw new UnsupportedImageSourceError(
        options.supplierHostsOnly
          ? "Image URL must be https on a supported supplier CDN"
          : "Image URL must be a public http/https address"
      );
    }

    await assertResolvedHostIsPublic(url);

    const headers: Record<string, string> = {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    };
    if (isAllowedSupplierImageUrl(url)) {
      headers.Referer = "https://www.aliexpress.com";
    }

    const res = await fetch(url, { redirect: "manual", signal, headers });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      await res.body?.cancel().catch(() => undefined);
      if (!location || hop >= MAX_REDIRECTS) {
        throw new UnsupportedImageSourceError("Remote image redirected too many times");
      }
      url = new URL(location, url).toString();
      continue;
    }

    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`Failed to fetch remote image: ${res.status} ${res.statusText}`);
    }

    const headerContentType = (res.headers.get("content-type") || "").toLowerCase();
    const buffer = await readCapped(res);
    const sniffed = sniffImageType(buffer);
    if (!sniffed && !headerContentType.startsWith("image/")) {
      throw new UnsupportedImageSourceError("Remote URL did not return a supported image");
    }
    if (!sniffed) {
      throw new UnsupportedImageSourceError("Remote URL returned an unsupported image format");
    }

    return { buffer, contentType: sniffed };
  }
}
