import assert from "node:assert/strict";
import test from "node:test";
import { MAX_STUDIO_RECIPES, normalizeStudioRecipes } from "./studio-recipes.ts";

test("normalizeStudioRecipes filters invalid entries, deduplicates, sorts newest first, and caps length", () => {
  const many = Array.from({ length: MAX_STUDIO_RECIPES + 5 }, (_, index) => ({
    id: `r-${index}`,
    name: `  配方 ${index}  `,
    prompt: `prompt ${index}`,
    createdAt: 1000 + index,
  }));
  const normalized = normalizeStudioRecipes([
    null,
    { id: "", name: "bad", prompt: "x", createdAt: 1 },
    { id: "r-0", name: "duplicate", prompt: "dup", createdAt: 999 },
    ...many,
  ]);
  assert.equal(normalized.length, MAX_STUDIO_RECIPES);
  assert.equal(normalized[0].id, `r-${MAX_STUDIO_RECIPES + 4}`);
  assert.equal(normalized[0].name, `配方 ${MAX_STUDIO_RECIPES + 4}`);
});
