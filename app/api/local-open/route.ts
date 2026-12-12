import { execFile, spawn } from "node:child_process";
import { access, readdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { NextRequest, NextResponse } from "next/server";
import { extractGeneratedFilename } from "../../../lib/image-export-name";
import { studioPath } from "../../../lib/studio-paths";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const execFileAsync = promisify(execFile);

async function findMacPhotoshopApp(): Promise<string | null> {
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

async function findWindowsPhotoshopExe(): Promise<string | null> {
  const roots = [
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    "C:\\Program Files",
  ].filter((value, index, list): value is string => Boolean(value) && list.indexOf(value) === index);

  for (const root of roots) {
    const adobeDir = path.join(root, "Adobe");
    try {
      const entries = (await readdir(adobeDir))
        .filter((name) => /^Adobe Photoshop/i.test(name))
        .sort()
        .reverse();
      for (const entry of entries) {
        const candidate = path.join(adobeDir, entry, "Photoshop.exe");
        try {
          await access(candidate);
          return candidate;
        } catch {
          // Try next version folder
        }
      }
    } catch {
      // Adobe directory not present under this root
    }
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
    if (process.platform === "win32") {
      if (target === "finder") {
        const child = spawn("explorer.exe", [`/select,${fullPath}`], {
          detached: true,
          stdio: "ignore",
        });
        child.unref();
        return NextResponse.json({ ok: true, target: "finder" });
      }
      const psExe = await findWindowsPhotoshopExe();
      if (!psExe) {
        return NextResponse.json({ error: "未在 Program Files\\Adobe 找到 Photoshop" }, { status: 404 });
      }
      const child = spawn(psExe, [fullPath], { detached: true, stdio: "ignore" });
      child.unref();
      return NextResponse.json({ ok: true, target: "photoshop", app: path.basename(psExe) });
    }

    if (process.platform === "darwin") {
      if (target === "finder") {
        await execFileAsync("/usr/bin/open", ["-R", fullPath]);
        return NextResponse.json({ ok: true, target: "finder" });
      }
      const photoshopApp = await findMacPhotoshopApp();
      if (!photoshopApp) {
        return NextResponse.json({ error: "未在 /Applications 找到 Adobe Photoshop" }, { status: 404 });
      }
      await execFileAsync("/usr/bin/open", ["-a", photoshopApp, fullPath]);
      return NextResponse.json({ ok: true, target: "photoshop", app: path.basename(photoshopApp) });
    }

    return NextResponse.json({ error: "当前系统暂不支持本地直开" }, { status: 400 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "打开本地文件失败" },
      { status: 500 },
    );
  }
}
