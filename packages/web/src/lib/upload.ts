export type UploadResult<R> = { ok: true; value: R } | { ok: false; error: Error };

/**
 * Runs `send` for each file with bounded concurrency while keeping input order.
 * Individual failures are collected without aborting remaining files.
 */
export async function uploadFilesOneByOne<F, R>(
  files: readonly F[],
  send: (file: F, index: number) => Promise<R>,
  options: {
    concurrency?: number;
    onSettled?: (index: number, result: UploadResult<R>) => void;
  } = {},
): Promise<UploadResult<R>[]> {
  const results: UploadResult<R>[] = new Array(files.length);
  const concurrency = Math.max(1, options.concurrency ?? 2);
  let next = 0;

  async function worker() {
    while (next < files.length) {
      const index = next++;
      let result: UploadResult<R>;
      try {
        result = { ok: true, value: await send(files[index], index) };
      } catch (err) {
        result = { ok: false, error: err instanceof Error ? err : new Error(String(err)) };
      }
      results[index] = result;
      options.onSettled?.(index, result);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, worker));
  return results;
}

export function triggerBlobDownload(bytes: Uint8Array | Blob, fileName: string, mimeType?: string) {
  const blob =
    bytes instanceof Blob
      ? bytes
      : new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
          type: mimeType ?? "application/octet-stream",
        });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function base64ToBytes(base64: string): Uint8Array {
  const bin = window.atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export function base64ToDataUrl(base64: string, mimeType: string): string {
  return `data:${mimeType};base64,${base64}`;
}
