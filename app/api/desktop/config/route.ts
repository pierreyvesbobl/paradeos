import { NextResponse } from "next/server";
import { db } from "@/lib/db/server";
import { getDesktopConfig } from "@/lib/desktop/config";
import { authenticateDesktop } from "@/lib/desktop/route-auth";

/** Réglages lus par l'app Mac : confidentialité par app, version, résumé du jour. */
export const runtime = "nodejs";

export async function GET(req: Request) {
  const auth = await authenticateDesktop(req, { write: false });
  if (!auth.ok) return auth.response;
  return NextResponse.json({ ok: true, ...(await getDesktopConfig(await db(), auth.userId)) });
}
