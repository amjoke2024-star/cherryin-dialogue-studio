export type ExportFilenameInput = {
  prompt?: string;
  createdAt?: number;
  index?: number;
  total?: number;
  width?: number;
  height?: number;
  ext?: string;
};

const GENERATED_SRC_PATTERN = /^\/generated\/([a-zA-Z0-9-]+\.(?:png|jpg|jpeg|webp))$/;

export function extractGeneratedFilename(src: string): string | null {
  const match = src.trim().match(GENERATED_SRC_PATTERN);
  return match ? match[1] : null;
}

export function formatShortDate(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "0000";
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${month}${day}`;
}

export function sanitizePromptSlug(prompt: string, maxChars = 12): string {
  const cleaned = prompt
    .replace(/@图\d+/g, " ")
    .replace(/[\\/:*?"<>|\r\n\t]+/g, " ")
    .replace(/[\s,，。！？!?；;、·—–-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!cleaned) return "";
  const chars = Array.from(cleaned);
  return chars.slice(0, maxChars).join("").replace(/_+$/g, "");
}

export function buildExportFilename({
  prompt = "",
  createdAt = Date.now(),
  index = 0,
  total = 1,
  width,
  height,
  ext = "png",
}: ExportFilenameInput): string {
  const safeExt = ext.replace(/[^a-zA-Z0-9]/g, "").toLowerCase() || "png";
  const parts = [formatShortDate(createdAt)];
  const slug = sanitizePromptSlug(prompt, 12);
  parts.push(slug || "studio");
  if (width && height && width > 0 && height > 0) {
    parts.push(`${Math.round(width)}x${Math.round(height)}`);
  }
  if (total > 1) {
    parts.push(String(index + 1));
  }
  return `${parts.join("_")}.${safeExt}`;
}
