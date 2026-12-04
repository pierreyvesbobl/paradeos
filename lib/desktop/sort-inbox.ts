import { and, asc, desc, eq, gte, isNull, lt, or } from "drizzle-orm";
import type { Database } from "@/db/client";
import { activityRules, desktopActivity } from "@/db/schema/desktop-activity";
import { projects } from "@/db/schema/projects";
import { parisDate } from "./day";

/**
 * Onglet Tri de /temps : les segments que ni les règles ni les indices
 * n'ont su rattacher, regroupés par app puis site ou titre, du plus lourd
 * au plus léger. Un geste sur un groupe trie tous ses segments, et peut
 * poser la règle qui triera les suivants.
 */

export type SortGroup = {
  key: string;
  appBundleId: string | null;
  appName: string | null;
  urlHost: string | null;
  /** Titre le plus fréquent du groupe (exemple affiché, base d'une règle « contient »). */
  title: string | null;
  minutes: number;
  segmentIds: string[];
  days: string[];
  firstAt: Date;
  lastAt: Date;
};

const MAX_GROUPS = 80;

export async function getSortInbox(
  conn: Database,
  userId: string,
  from: Date,
  to: Date,
): Promise<SortGroup[]> {
  const rows = await conn
    .select({
      id: desktopActivity.id,
      startedAt: desktopActivity.startedAt,
      endedAt: desktopActivity.endedAt,
      appBundleId: desktopActivity.appBundleId,
      appName: desktopActivity.appName,
      windowTitle: desktopActivity.windowTitle,
      urlHost: desktopActivity.urlHost,
    })
    .from(desktopActivity)
    .where(
      and(
        eq(desktopActivity.userId, userId),
        eq(desktopActivity.matchStatus, "unmatched"),
        isNull(desktopActivity.timeEntryId),
        or(eq(desktopActivity.kind, "active"), eq(desktopActivity.awayVerdict, "worked")),
        gte(desktopActivity.startedAt, from),
        lt(desktopActivity.startedAt, to),
      ),
    )
    .orderBy(asc(desktopActivity.startedAt));

  const groups = new Map<string, SortGroup & { ms: number; titles: Map<string, number> }>();
  for (const r of rows) {
    const host = r.urlHost?.replace(/^www\./, "") ?? null;
    // Un site se trie en bloc ; une app sans URL se trie par titre de fenêtre.
    const key = `${r.appBundleId ?? r.appName ?? "?"}|${host ?? r.windowTitle ?? ""}`;
    const ms = r.endedAt.getTime() - r.startedAt.getTime();
    const day = parisDate(r.startedAt);
    const g = groups.get(key) ?? {
      key,
      appBundleId: r.appBundleId,
      appName: r.appName,
      urlHost: host,
      title: null,
      minutes: 0,
      segmentIds: [],
      days: [],
      firstAt: r.startedAt,
      lastAt: r.endedAt,
      ms: 0,
      titles: new Map<string, number>(),
    };
    g.ms += ms;
    g.segmentIds.push(r.id);
    if (!g.days.includes(day)) g.days.push(day);
    if (r.endedAt > g.lastAt) g.lastAt = r.endedAt;
    if (r.windowTitle) g.titles.set(r.windowTitle, (g.titles.get(r.windowTitle) ?? 0) + ms);
    groups.set(key, g);
  }
  return [...groups.values()]
    .map(({ ms, titles, ...g }) => ({
      ...g,
      minutes: Math.max(1, Math.round(ms / 60_000)),
      title: [...titles.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
    }))
    .sort((a, b) => b.minutes - a.minutes)
    .slice(0, MAX_GROUPS);
}

export type RuleRow = {
  id: string;
  team: boolean;
  scope: "app" | "title_contains" | "title_starts" | "url_host" | "url_prefix";
  pattern: string;
  appBundleId: string | null;
  ignore: boolean;
  projectId: string | null;
  projectName: string | null;
};

/** Règles visibles par l'utilisateur : les siennes et celles de l'équipe. */
export async function listActivityRules(conn: Database, userId: string): Promise<RuleRow[]> {
  const rows = await conn
    .select({
      id: activityRules.id,
      userId: activityRules.userId,
      scope: activityRules.scope,
      pattern: activityRules.pattern,
      appBundleId: activityRules.appBundleId,
      ignore: activityRules.ignore,
      projectId: activityRules.projectId,
      projectName: projects.name,
    })
    .from(activityRules)
    .leftJoin(projects, eq(projects.id, activityRules.projectId))
    .where(or(eq(activityRules.userId, userId), isNull(activityRules.userId)))
    .orderBy(desc(activityRules.createdAt));
  return rows.map(({ userId: owner, ...r }) => ({ ...r, team: owner === null }));
}
