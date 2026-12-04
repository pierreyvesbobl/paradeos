import { and, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { desktopActivity } from "@/db/schema/desktop-activity";
import { timeEntries } from "@/db/schema/time-entries";
import { classifyUserActivity } from "./classify-db";

/** Conservation par défaut du détail après validation, à la TraceTime. */
export const DEFAULT_RETENTION_DAYS = 7;
/** Un segment jamais validé est effacé au bout de ce délai. */
export const UNVALIDATED_MAX_DAYS = 60;

export function retentionDays(raw: string | null): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 && n <= 365 ? Math.floor(n) : DEFAULT_RETENTION_DAYS;
}

/**
 * Efface le détail (titre, adresse) des segments validés depuis plus de
 * `days` jours : il reste la durée, l'app et le projet. Supprime les
 * segments jamais validés au-delà de 60 jours.
 */
export async function purgeDesktopDetails(
  conn: Database,
  days: number,
  now = new Date(),
): Promise<{ purged: number; deleted: number }> {
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  const validated = conn
    .select({ id: timeEntries.id })
    .from(timeEntries)
    .where(lt(timeEntries.endAt, cutoff));
  const purged = await conn
    .update(desktopActivity)
    .set({
      windowTitle: null,
      urlHost: null,
      urlPath: null,
      purgedAt: sql`now()`,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        isNull(desktopActivity.purgedAt),
        isNotNull(desktopActivity.timeEntryId),
        inArray(desktopActivity.timeEntryId, validated),
      ),
    )
    .returning({ id: desktopActivity.id });
  const deleted = await conn
    .delete(desktopActivity)
    .where(
      and(
        isNull(desktopActivity.timeEntryId),
        lt(desktopActivity.endedAt, new Date(now.getTime() - UNVALIDATED_MAX_DAYS * 86_400_000)),
      ),
    )
    .returning({ id: desktopActivity.id });
  return { purged: purged.length, deleted: deleted.length };
}

/**
 * Rejoue le classement des 14 derniers jours pour chaque utilisateur actif :
 * une règle d'équipe, un dépôt relié ou un rendez-vous rattaché depuis
 * profite aux segments déjà reçus.
 */
export async function reclassifyRecent(conn: Database, now = new Date()): Promise<number> {
  const from = new Date(now.getTime() - 14 * 86_400_000);
  const users = await conn
    .selectDistinct({ userId: desktopActivity.userId })
    .from(desktopActivity)
    .where(and(isNull(desktopActivity.timeEntryId), eq(desktopActivity.kind, "active")));
  for (const { userId } of users) {
    await classifyUserActivity(conn, userId, { from, to: now });
  }
  return users.length;
}
