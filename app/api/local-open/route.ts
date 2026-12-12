import { execFile } from "node:child_process";
import { access, readdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { NextRequest, NextResponse } from "next/server";
import { extractGeneratedFilename } from "../../../lib/image-export-name";
import { studioPath } from "../../../lib/studio-paths";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const execFileAsync = promisify(execFile);

async function findPhotoshopApp(): Promise<string | null> {
  const appsDir = "/Applications";
  try {
    const entries = (await readdir(appsDir))
      .filter((name) => /^Adobe Photoshop/i.test(name))
      .sort()
      .reverse();
    for (const entry of entries) {
      const full = path.join(appsDir, entry);
      if (entry.endsWith(".app")) return full;
      try {
        const sub = (await readdir(full))
          .filter((name) => name.endsWith(".app") && /Photoshop/i.test(name))
          .sort()
          .reverse();
        if (sub[0]) return path.join(full, sub[0]);
      } catch {
        // Not a directory or unreadable
      }
    }
  } catch {
    return null;
  }
  return null;
}

export async function POST(request: NextRequest) {
  let body: { src?: unknown; target?: unknown };
  try {
    body = (await request.json()) as { src?: unknown; target?: unknown };
  } catch {
    return NextResponse.json({ error: "请求格式错误" }, { status: 400 });
  }

  const src = typeof body.src === "string" ? body.src : "";
  const target = body.target === "photoshop" || body.target === "finder" ? body.target : null;
  if (!target) {
    return NextResponse.json({ error: "不支持的打开方式" }, { status: 400 });
  }

  const filename = extractGeneratedFilename(src);
  if (!filename) {
    return NextResponse.json({ error: "仅支持打开本地生成的图片文件" }, { status: 400 });
  }

  const fullPath = studioPath("public", "generated", filename);
  try {
    await access(fullPath);
  } catch {
    return NextResponse.json({ error: "本地原图文件不存在" }, { status: 404 });
  }

  try {
    if (target === "finder") {
      await execFileAsync("/usr/bin/open", ["-R", fullPath]);
      return NextResponse.json({ ok: true, target: "finder" });
    }
    const photoshopApp = await findPhotoshopApp();
    if (!photoshopApp) {
      return NextResponse.json({ error: "未在 /Applications 找到 Adobe Photoshop" }, { status: 404 });
    }
    await execFileAsync("/usr/bin/open", ["-a", photoshopApp, fullPath]);
    return NextResponse.json({ ok: true, target: "photoshop", app: path.basename(photoshopApp) });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "打开本地文件失败" },
      { status: 500 },
    );
  }
}
