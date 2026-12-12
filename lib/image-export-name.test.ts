import assert from "node:assert/strict";
import test from "node:test";
import {
  buildExportFilename,
  extractGeneratedFilename,
  sanitizePromptSlug,
} from "./image-export-name.ts";

test("extractGeneratedFilename accepts only safe /generated/ filenames", () => {
  assert.equal(
    extractGeneratedFilename("/generated/1795501455730-da4399d3.png"),
    "1795501455730-da4399d3.png",
  );
  assert.equal(extractGeneratedFilename("/generated/../secret.png"), null);
  assert.equal(extractGeneratedFilename("https://example.com/a.png"), null);
  assert.equal(extractGeneratedFilename("data:image/png;base64,abc"), null);
});

test("sanitizePromptSlug strips mentions, illegal chars, and truncates cleanly", () => {
  assert.equal(
    sanitizePromptSlug("@图1 居测C2白棚主图：高调极简/4K超清"),
    "居测C2白棚主图：高调极",
  );
  assert.equal(sanitizePromptSlug("   ///:::   "), "");
});

test("buildExportFilename formats date, prompt slug, dimensions, and index", () => {
  const createdAt = new Date(2026, 11, 12, 14, 0, 0).getTime();
  assert.equal(
    buildExportFilename({
      prompt: "居测C2 包装盒白棚摄影",
      createdAt,
      width: 2048,
      height: 2048,
      index: 0,
      total: 1,
    }),
    "1212_居测C2_包装盒白棚摄影_2048x2048.png",
  );
  assert.equal(
    buildExportFilename({
      prompt: "",
      createdAt,
      index: 1,
      total: 4,
    }),
    "1212_studio_2.png",
  );
});
