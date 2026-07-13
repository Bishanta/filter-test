import { readdir } from "fs/promises";
import { join } from "path";
import { NextResponse } from "next/server";

export async function GET() {
    const dir = join(process.cwd(), "public", "assets");
    const entries = await readdir(dir);
    const glbs = entries.filter(f => f.toLowerCase().endsWith(".glb")).sort();
    return NextResponse.json({ files: glbs });
}
