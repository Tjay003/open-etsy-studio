/**
 * Shared upload size limits and browser-safe error helpers.
 * Local-first Open Etsy Studio allows larger uploads than hosted serverless caps.
 */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export const OVERSIZE_UPLOAD_MESSAGE =
  "This file is over 20 MB. Resize it or use a smaller export.";

export const TOTAL_OVERSIZE_UPLOAD_MESSAGE =
  "These images add up to more than 20 MB. Pick fewer or smaller images.";

export const NOT_UPLOADED_MESSAGE = "Not uploaded";

export function findOversizedFile<T extends { size: number }>(
  files: readonly T[]
): T | undefined {
  return files.find((file) => file.size > MAX_UPLOAD_BYTES);
}
