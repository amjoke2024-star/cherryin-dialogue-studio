import { readdir, readFile, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import {
  planStorageCleanup,
  type GeneratedFileEntry,
  type HistoryLikeTurn,
} from "../../../lib/storage-cleanup";
import { studioPath } from "../../../lib/studio-paths";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const generatedDir = studioPath("public", "generated");
const historyFile = studioPath("data", "history.json");
const IMAGE_FILE_PATTERN = /^[a-zA-Z0-9-]+\.(?:png|jpg|jpeg|webp)$/;

async function listGeneratedFiles(): Promise<GeneratedFileEntry[]> {
  try {
    const names = await readdir(generatedDir);
    const entries: GeneratedFileEntry[] = [];
    for (const filename of names) {
      if (!IMAGE_FILE_PATTERN.test(filename)) continue;
      try {
        const info = await stat(path.join(generatedDir, filename));
        if (info.isFile()) {
          entries.push({ filename, size: info.size, mtimeMs: info.mtimeMs });
        }
      } catch {
        // Ignore vanished files
      }
    }
    return entries;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function readHistoryTurns(): Promise<HistoryLikeTurn[]> {
  try {
    const parsed = JSON.parse(await readFile(historyFile, "utf8")) as unknown;
    return Array.isArray(parsed) ? (parsed as HistoryLikeTurn[]) : [];
  } catch {
    return [];
  }
}

function parseMaxAgeDays(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 30;
  return Math.max(7, Math.min(365, Math.round(num)));
}

export async function GET(request: NextRequest) {
  const maxAgeDays = parseMaxAgeDays(request.nextUrl.searchParams.get("days") ?? 30);
  const [files, history] = await Promise.all([listGeneratedFiles(), readHistoryTurns()]);
  const plan = planStorageCleanup({ files, history, maxAgeDays });
  return NextResponse.json({
    totalFiles: plan.totalFiles,
    totalBytes: plan.totalBytes,
    protectedCount: plan.protectedCount,
    reclaimableCount: plan.reclaimableFiles.length,
    reclaimableBytes: plan.reclaimableBytes,
    maxAgeDays: plan.maxAgeDays,
  });
}

export async function POST(request: NextRequest) {
  let maxAgeDays = 30;
  try {
    const body = (await request.json()) as { maxAgeDays?: unknown };
    if (body?.maxAgeDays !== undefined) maxAgeDays = parseMaxAgeDays(body.maxAgeDays);
  } catch {
    // Use default 30 days
  }

  const [files, history] = await Promise.all([listGeneratedFiles(), readHistoryTurns()]);
  const plan = planStorageCleanup({ files, history, maxAgeDays });

  let deletedCount = 0;
  let freedBytes = 0;
  for (const file of plan.reclaimableFiles) {
    try {
      await unlink(path.join(generatedDir, file.filename));
      deletedCount += 1;
      freedBytes += file.size;
    } catch {
      // Ignore already-deleted files
    }
  }

  return NextResponse.json({
    deletedCount,
    freedBytes,
    remainingFiles: Math.max(0, plan.totalFiles - deletedCount),
    remainingBytes: Math.max(0, plan.totalBytes - freedBytes),
    protectedCount: plan.protectedCount,
    maxAgeDays: plan.maxAgeDays,
  });
}
