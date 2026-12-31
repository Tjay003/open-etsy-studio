/**
 * Pure ESM helpers for detecting Google Flow rate/quota/credit limits
 * without false-positives on normal product names, prompts, or UI chrome.
 */

export const FLOW_RATE_LIMIT_PATTERNS = [
  /\brate[\s_-]*limit(?:ed|s|ing)?\b/i,
  /\btoo many requests\b/i,
  /\bHTTP\s*429\b/i,
  /\bTOO_MANY_REQUESTS\b/,
  /\bRESOURCE_EXHAUSTED\b/,
  /\bRATE_LIMIT_EXCEEDED\b/,
  /\bQUOTA_EXCEEDED\b/,
  /\bUSER_QUOTA_EXCEEDED\b/,
  /\bPUBLIC_ERROR_USER_RATE_LIMITED\b/,
  /\bINSUFFICIENT_CREDITS\b/,
  /\bquota[\s_-]*(?:has been |is )?(?:exceeded|reached|exhausted|depleted|used up|limit)\b/i,
  /\b(?:exceeded|reached|hit)\s+(?:your\s+)?(?:daily|hourly|monthly|current|usage|generation|image|request|account|plan|free)?\s*(?:rate\s+)?(?:quota|limit)\b/i,
  /\b(?:daily|hourly|monthly|usage|generation|image|request)\s+(?:quota|limit)\s+(?:reached|exceeded|hit|exhausted)\b/i,
  /\b(?:out of|insufficient|not enough|no more|zero|0\s+remaining)\s+(?:AI\s+|Flow\s+|monthly\s+|daily\s+)?credits\b/i,
  /\bno\s+credits\s+(?:left|remaining|available)\b/i,
  /\bcredits\s+(?:are\s+)?(?:exhausted|depleted|used up|finished)\b/i,
  /\btemporarily\s+(?:unavailable|limited|throttled|rate[\s_-]*limited)\b/i,
  /\btry\s+again\s+(?:later|tomorrow|in\s+\d+\s*(?:sec|second|min|minute|hr|hour|day)s?)\b/i,
  /\bhigh\s+demand\b[^.]{0,80}\btry\s+again\b/i,
  /\bcan['’]?t\s+generate\s+(?:the\s+\d+\s+|more\s+|any\s+more\s+)?images?\b[^.]{0,40}\bright\s+now\b/i,
  /\bunable\s+to\s+generate\s+(?:more\s+)?images?\s+(?:right\s+now|at\s+this\s+time)\b/i,
  /\bhas\s+\d+\s+images?\s+left\s+in\s+(?:its|your)\s+\d+[\s-]*(?:hour|hr|day)\s+window\b/i,
  /\b0\s+images?\s+left\b/i,
  /\bupgrade\s+to\s+raise\s+the\s+limit\b/i,
  /\bwait\s+for\s+the\s+reset\b/i,
  /\bresets?\s+in\s+(?:about\s+)?\d+\s*(?:sec|second|min|minute|hr|hour|day)s?\b/i,
];

const FLOW_HOST_RE =
  /flow\.google\.com|aisandbox-pa\.googleapis\.com|labs\.google|generativelanguage\.googleapis\.com/i;

const STATIC_ASSET_RE =
  /\.(?:js|mjs|css|png|jpe?g|webp|gif|svg|woff2?|ttf|ico|map)(?:\?|$)/i;

function normalizeText(raw) {
  if (typeof raw !== "string") return "";
  return raw.replace(/\s+/g, " ").trim();
}

function truncateSnippet(text, maxLen = 180) {
  const clean = normalizeText(text);
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * Checks whether a DOM/error/response string indicates a Google Flow rate,
 * quota, or credit limit.
 */
export function matchFlowRateLimitText(text) {
  const clean = normalizeText(text);
  if (!clean) return { matched: false, snippet: null };

  for (const pattern of FLOW_RATE_LIMIT_PATTERNS) {
    const m = clean.match(pattern);
    if (!m) continue;
    const idx = m.index ?? 0;
    const start = Math.max(0, idx - 60);
    const end = Math.min(clean.length, idx + m[0].length + 140);
    return {
      matched: true,
      snippet: truncateSnippet(clean.slice(start, end), 240),
    };
  }
  return { matched: false, snippet: null };
}

/**
 * Classifies an HTTP response from Google Flow APIs for rate/quota/credit limits.
 */
export function classifyFlowHttpResponse({
  url = "",
  status = 0,
  contentType = "",
  bodyText = "",
} = {}) {
  const u = String(url || "");
  if (!FLOW_HOST_RE.test(u) || STATIC_ASSET_RE.test(u)) {
    return { rateLimited: false, code: null, reason: null };
  }

  const ct = String(contentType || "").toLowerCase();
  const isTextLike = !ct || ct.includes("json") || ct.includes("text");
  const bodySnippet = isTextLike ? matchFlowRateLimitText(bodyText) : { matched: false, snippet: null };

  if (status === 429) {
    return {
      rateLimited: true,
      code: "HTTP_429",
      reason:
        bodySnippet.snippet || "Google Flow returned HTTP 429 (Too Many Requests).",
    };
  }

  if (
    (status === 400 || status === 402 || status === 403 || status === 503) &&
    isTextLike &&
    bodySnippet.matched
  ) {
    return {
      rateLimited: true,
      code: `HTTP_${status}`,
      reason: bodySnippet.snippet,
    };
  }

  return { rateLimited: false, code: null, reason: null };
}

/**
 * Formats a clear, user-facing error message when Flow is stopped for a limit.
 */
export function formatFlowRateLimitError(
  reason,
  { importedCount = 0, expectedCount = 0 } = {}
) {
  const cleanReason = normalizeText(reason);
  const base =
    importedCount > 0
      ? `Google Flow hit a rate or quota limit after importing ${importedCount}/${expectedCount} scene(s) and was stopped. Wait for your Flow limit to reset before retrying, or use your saved $0 I2I Prompt Pack in Scenes & Prompts.`
      : "Google Flow hit a rate or quota limit and was stopped. Your SEO copy and $0 I2I Prompt Pack are still saved—wait for your Flow limit to reset before retrying, or paste the saved prompts into Gemini/ChatGPT and drop the images into Photo Cleaner.";

  if (!cleanReason) return base;
  const lowerReason = cleanReason.toLowerCase();
  if (lowerReason.includes("google flow hit a rate or quota limit")) {
    return base;
  }
  return `${base} (${truncateSnippet(cleanReason, 180)})`;
}
