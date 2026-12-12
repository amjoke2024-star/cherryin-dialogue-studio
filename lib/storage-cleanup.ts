import { extractGeneratedFilename } from "./image-export-name.ts";

export type GeneratedFileEntry = {
  filename: string;
  size: number;
  mtimeMs: number;
};

export type HistoryLikeTurn = {
  images?: string[];
  favorite?: boolean;
};

export type StorageCleanupPlan = {
  totalFiles: number;
  totalBytes: number;
  protectedCount: number;
  reclaimableFiles: GeneratedFileEntry[];
  reclaimableBytes: number;
  maxAgeDays: number;
};

export function planStorageCleanup({
  files,
  history,
  maxAgeDays = 30,
  now = Date.now(),
}: {
  files: GeneratedFileEntry[];
  history: HistoryLikeTurn[];
  maxAgeDays?: number;
  now?: number;
}): StorageCleanupPlan {
  const protectedNames = new Set<string>();
  for (const turn of history) {
    if (!turn.favorite || !Array.isArray(turn.images)) continue;
    for (const src of turn.images) {
      const filename = typeof src === "string" ? extractGeneratedFilename(src) : null;
      if (filename) protectedNames.add(filename);
    }
  }

  const cutoffMs = now - Math.max(1, maxAgeDays) * 24 * 60 * 60 * 1000;
  let totalBytes = 0;
  let protectedCount = 0;
  let reclaimableBytes = 0;
  const reclaimableFiles: GeneratedFileEntry[] = [];

  for (const file of files) {
    totalBytes += file.size;
    if (protectedNames.has(file.filename)) {
      protectedCount += 1;
      continue;
    }
    if (file.mtimeMs < cutoffMs) {
      reclaimableFiles.push(file);
      reclaimableBytes += file.size;
    }
  }

  return {
    totalFiles: files.length,
    totalBytes,
    protectedCount,
    reclaimableFiles,
    reclaimableBytes,
    maxAgeDays,
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
