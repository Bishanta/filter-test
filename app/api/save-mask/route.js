import { writeFile } from "fs/promises";
import { join } from "path";
import { NextResponse } from "next/server";

export async function POST(req) {
    const url = new URL(req.url);
    const raw = url.searchParams.get("name") || "output";
    // strip path separators and dangerous chars, ensure .glb extension
    const base = raw.replace(/[/\\?%*:|"<>]/g, "_").replace(/\.glb$/i, "");
    const filename = base + ".glb";
    const buf = await req.arrayBuffer();
    const dest = join(process.cwd(), "public", "assets", filename);
    await writeFile(dest, Buffer.from(buf));
    return NextResponse.json({ ok: true, file: filename });
}
