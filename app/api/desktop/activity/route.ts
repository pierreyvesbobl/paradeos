import { NextResponse } from "next/server";
import { db } from "@/lib/db/server";
import { ingestDesktopActivity } from "@/lib/desktop/ingest";
import { authenticateDesktop } from "@/lib/desktop/route-auth";
import { desktopIngestSchema } from "@/lib/schemas/desktop-activity";

/**
 * Segments d'activité poussés par l'app Mac « Parade Temps » (desktop/).
 * Auth : jeton OAuth ou personnel, comme /api/mcp. Pas de CORS : seul un
 * client natif appelle cette route.
 */
export const runtime = "nodejs";

export async function POST(req: Request) {
  const auth = await authenticateDesktop(req, { write: true });
  if (!auth.ok) return auth.response;

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "JSON invalide." }, { status: 400 });
  }
  const parsed = desktopIngestSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: "Lot invalide.", issues: parsed.error.issues.slice(0, 5) },
      { status: 400 },
    );
  }
  const result = await ingestDesktopActivity(await db(), auth.userId, parsed.data);
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error }, { status: result.status });
  }
  return NextResponse.json(result);
}
