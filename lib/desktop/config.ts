import { and, eq, gte, ilike, lt, notInArray, or, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { activityAppPrivacy, desktopActivity } from "@/db/schema/desktop-activity";
import { entities } from "@/db/schema/entities";
import { projects } from "@/db/schema/projects";
import { CLOSED_STATUSES } from "@/lib/repos/link";
import { parisDate, parisDayBounds } from "./day";
import { DEFAULT_EXCLUDED_APPS, type PrivacyLevel } from "./privacy";
import { DESKTOP_DOWNLOAD_URL, DESKTOP_LATEST_VERSION } from "./release";

export type DayMinutes = {
  /** Activité captée, pauses tranchées « je travaillais » comprises. */
  tracked: number;
  /** Déjà validée en créneaux réalisés. */
  validated: number;
  /** Un projet est proposé, reste à valider. */
  suggested: number;
  /** Aucun projet : à trier. */
  toSort: number;
};

/** Minutes du jour, par état. Somme des segments (indicatif pour le menu). */
export async function dayMinutes(
  conn: Database,
  userId: string,
  date: string,
): Promise<DayMinutes> {
  const { start, end } = parisDayBounds(date);
  const minutes = sql<number>`coalesce(round(sum(extract(epoch from (${desktopActivity.endedAt} - ${desktopActivity.startedAt}))) / 60), 0)::int`;
  const rows = await conn
    .select({
      status: desktopActivity.matchStatus,
      imputed: sql<boolean>`${desktopActivity.timeEntryId} is not null`,
      minutes,
    })
    .from(desktopActivity)
    .where(
      and(
        eq(desktopActivity.userId, userId),
        gte(desktopActivity.startedAt, start),
        lt(desktopActivity.startedAt, end),
        or(eq(desktopActivity.kind, "active"), eq(desktopActivity.awayVerdict, "worked")),
      ),
    )
    .groupBy(desktopActivity.matchStatus, sql`${desktopActivity.timeEntryId} is not null`);
  const out: DayMinutes = { tracked: 0, validated: 0, suggested: 0, toSort: 0 };
  for (const r of rows) {
    const m = Number(r.minutes);
    if (r.status === "ignored") continue;
    out.tracked += m;
    if (r.imputed) out.validated += m;
    else if (r.status === "unmatched") out.toSort += m;
    else out.suggested += m;
  }
  return out;
}

export type DesktopConfig = {
  latestVersion: string;
  downloadUrl: string;
  privacy: { bundleId: string; name: string | null; level: PrivacyLevel; isDefault: boolean }[];
  today: DayMinutes & { date: string };
};

export async function getDesktopConfig(conn: Database, userId: string): Promise<DesktopConfig> {
  const date = parisDate();
  const [rows, today] = await Promise.all([
    conn
      .select({
        bundleId: activityAppPrivacy.appBundleId,
        name: activityAppPrivacy.appName,
        level: activityAppPrivacy.level,
      })
      .from(activityAppPrivacy)
      .where(eq(activityAppPrivacy.userId, userId)),
    dayMinutes(conn, userId, date),
  ]);
  const set = new Set(rows.map((r) => r.bundleId.toLowerCase()));
  const privacy = [
    ...rows.map((r) => ({ ...r, isDefault: false })),
    ...DEFAULT_EXCLUDED_APPS.filter((a) => !set.has(a.bundleId.toLowerCase())).map((a) => ({
      bundleId: a.bundleId,
      name: a.name,
      level: "excluded" as const,
      isDefault: true,
    })),
  ];
  return {
    latestVersion: DESKTOP_LATEST_VERSION,
    downloadUrl: DESKTOP_DOWNLOAD_URL,
    privacy,
    today: { ...today, date },
  };
}

/** Recherche de projets ouverts (fenêtre de retour de pause de l'app). */
export async function searchOpenProjects(conn: Database, q: string, limit = 8) {
  const term = q.trim();
  return conn
    .select({ id: projects.id, name: projects.name, entityName: entities.name })
    .from(projects)
    .leftJoin(entities, eq(entities.id, projects.entityId))
    .where(
      and(
        notInArray(projects.status, [...CLOSED_STATUSES]),
        term ? or(ilike(projects.name, `%${term}%`), ilike(entities.name, `%${term}%`)) : undefined,
      ),
    )
    .orderBy(sql`${projects.updatedAt} desc`)
    .limit(limit);
}
