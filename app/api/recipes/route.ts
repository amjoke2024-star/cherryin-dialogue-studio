import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { normalizeStudioRecipes } from "../../../lib/studio-recipes";
import { studioPath } from "../../../lib/studio-paths";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dataDirectory = studioPath("data");
const recipesFile = path.join(dataDirectory, "recipes.json");
let writeQueue = Promise.resolve();

async function readRecipes() {
  try {
    const parsed = JSON.parse(await readFile(recipesFile, "utf8")) as unknown;
    return Array.isArray(parsed) ? normalizeStudioRecipes(parsed) : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function writeRecipes(items: unknown[]) {
  const normalized = normalizeStudioRecipes(items);
  writeQueue = writeQueue.then(async () => {
    await mkdir(dataDirectory, { recursive: true });
    const temporaryFile = `${recipesFile}.${process.pid}.tmp`;
    await writeFile(temporaryFile, JSON.stringify(normalized), "utf8");
    await rename(temporaryFile, recipesFile);
  });
  await writeQueue;
  return normalized;
}

export async function GET() {
  try {
    return NextResponse.json({ recipes: await readRecipes() });
  } catch {
    return NextResponse.json({ recipes: [] });
  }
}

export async function PUT(request: NextRequest) {
  let body: { recipes?: unknown };
  try {
    body = (await request.json()) as { recipes?: unknown };
  } catch {
    return NextResponse.json({ error: "配方格式错误" }, { status: 400 });
  }
  if (!Array.isArray(body.recipes)) {
    return NextResponse.json({ error: "配方列表格式错误" }, { status: 400 });
  }
  try {
    const saved = await writeRecipes(body.recipes);
    return NextResponse.json({ recipes: saved });
  } catch {
    return NextResponse.json({ error: "保存配方失败" }, { status: 500 });
  }
}
