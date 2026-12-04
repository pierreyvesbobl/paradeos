import { NextResponse } from "next/server";
import { db } from "@/lib/db/server";
import { searchOpenProjects } from "@/lib/desktop/config";
import { authenticateDesktop } from "@/lib/desktop/route-auth";

/** Recherche de projets ouverts pour la fenêtre « Je travaillais sur… » de l'app Mac. */
export const runtime = "nodejs";

export async function GET(req: Request) {
  const auth = await authenticateDesktop(req, { write: false });
  if (!auth.ok) return auth.response;
  const q = new URL(req.url).searchParams.get("q")?.slice(0, 100) ?? "";
  return NextResponse.json({ ok: true, projects: await searchOpenProjects(await db(), q) });
}
