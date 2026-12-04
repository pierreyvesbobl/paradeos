/**
 * Entretien nocturne de l'activité de l'app Mac : rejoue le classement des
 * 14 derniers jours (règles d'équipe, dépôts reliés depuis), puis efface le
 * détail des segments validés au-delà de la rétention (cf. lib/desktop/retention.ts).
 *
 * Auth : `Authorization: Bearer <CRON_SECRET>`. Planifié par Vercel (vercel.json).
 */

import { cronResponse, cronRun, cronUnauthorized } from "@/lib/cron/auth";
import { db } from "@/lib/db/server";
import { purgeDesktopDetails, reclassifyRecent, retentionDays } from "@/lib/desktop/retention";
import { getSetting, SETTING_KEYS } from "@/lib/settings";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

async function run(request: Request): Promise<Response> {
  const unauthorized = cronUnauthorized(request);
  if (unauthorized) return unauthorized;
  const conn = await db();
  const users = await reclassifyRecent(conn);
  const days = retentionDays(await getSetting(SETTING_KEYS.DESKTOP_RETENTION_DAYS));
  const purge = await purgeDesktopDetails(conn, days);
  return cronResponse({ failed: 0, reclassifiedUsers: users, retentionDays: days, ...purge });
}

/** `?detach=1` : répond tout de suite, le travail continue (cf. `cronRun`). */
export function GET(request: Request) {
  return cronRun(request, () => run(request));
}
