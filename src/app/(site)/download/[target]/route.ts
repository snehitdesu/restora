import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { NextResponse, type NextRequest } from "next/server";
import { TARGETS, artifactUrl, latestForDesktop, localArtifactPath, signedArtifactUrl, type TargetKey } from "@/site/release";

// Read RESTORA_DOWNLOAD_BASE_URL per request: the release host can be changed
// without rebuilding the website.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const CONTENT_TYPES: Record<string, string> = {
  ".exe": "application/vnd.microsoft.portable-executable",
  ".dmg": "application/x-apple-diskimage",
};

/**
 * /download/<target> → 302 to the published artifact, or back to /download when it is not published.
 * Under `next dev` with no release host, streams the local build from RESTORA_LOCAL_ARTIFACT_DIR instead.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ target: string }> }) {
  const { target } = await params;
  // Installed desktops ask this for their update button (desktop/main/updater.ts). 404 when nothing is published.
  if (target === "latest.json") {
    const latest = latestForDesktop();
    return NextResponse.json(latest ?? { error: "No desktop release is published" }, { status: latest ? 200 : 404, headers: { "Cache-Control": "public, max-age=300" } });
  }
  if (!Object.hasOwn(TARGETS, target)) return new NextResponse("Not found", { status: 404 });
  const key = target as TargetKey;
  const url = artifactUrl(key);
  if (url) return NextResponse.redirect(url, 302);

  // Private release bucket: a fresh signed link to this one file, valid for minutes; never cached, never logged.
  const signed = signedArtifactUrl(key);
  if (signed) {
    const res = NextResponse.redirect(signed, 302);
    res.headers.set("Cache-Control", "no-store");
    return res;
  }

  const local = localArtifactPath(key);
  if (local) return serveLocal(local);

  // A relative Location: behind the hosting proxy the request URL is the container's internal address (localhost:3000),
  // so an absolute URL built from it would send visitors to a host that does not exist for them.
  return new NextResponse(null, { status: 302, headers: { Location: `/download?unavailable=${encodeURIComponent(target)}` } });
}

function serveLocal(file: string): Response {
  const name = path.basename(file);
  let size: number;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw new Error("not a file");
    size = stat.size;
  } catch {
    return new NextResponse(`Installer not found in RESTORA_LOCAL_ARTIFACT_DIR: ${name}.`, {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
  const ext = path.extname(name).toLowerCase();
  const body = Readable.toWeb(fs.createReadStream(file)) as ReadableStream<Uint8Array>;
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": CONTENT_TYPES[ext] ?? "application/octet-stream",
      "Content-Length": String(size),
      "Content-Disposition": `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "Cache-Control": "no-store",
    },
  });
}
