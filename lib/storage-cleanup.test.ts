import assert from "node:assert/strict";
import test from "node:test";
import { formatBytes, planStorageCleanup } from "./storage-cleanup.ts";

test("planStorageCleanup protects favorited images and selects only old non-favorited files", () => {
  const now = new Date("2026-12-12T00:00:00Z").getTime();
  const day = 24 * 60 * 60 * 1000;
  const plan = planStorageCleanup({
    now,
    maxAgeDays: 30,
    files: [
      { filename: "old-fav.png", size: 5_000_000, mtimeMs: now - 45 * day },
      { filename: "old-unfav.png", size: 4_000_000, mtimeMs: now - 45 * day },
      { filename: "recent-unfav.png", size: 3_000_000, mtimeMs: now - 5 * day },
      { filename: "orphan-old.png", size: 2_000_000, mtimeMs: now - 60 * day },
    ],
    history: [
      { favorite: true, images: ["/generated/old-fav.png"] },
      { favorite: false, images: ["/generated/old-unfav.png", "/generated/recent-unfav.png"] },
    ],
  });

  assert.equal(plan.totalFiles, 4);
  assert.equal(plan.totalBytes, 14_000_000);
  assert.equal(plan.protectedCount, 1);
  assert.deepEqual(
    plan.reclaimableFiles.map((f) => f.filename),
    ["old-unfav.png", "orphan-old.png"],
  );
  assert.equal(plan.reclaimableBytes, 6_000_000);
});

test("formatBytes prints human-readable sizes", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(2048), "2.0 KB");
  assert.equal(formatBytes(5 * 1024 * 1024), "5.0 MB");
});
