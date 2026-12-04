import { and, eq, gt, inArray, isNotNull, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { claudeCodeActivity } from "@/db/schema/claude-activity";
import { activityRules, desktopActivity } from "@/db/schema/desktop-activity";
import { entities } from "@/db/schema/entities";
import { projectRepos } from "@/db/schema/project-repos";
import { projects } from "@/db/schema/projects";
import { timeEntries } from "@/db/schema/time-entries";
import { CLOSED_STATUSES } from "@/lib/repos/link";
import { type Classification, type ClassifierContext, classifySegment } from "./classify";

/**
 * Collecte en base de ce que le classement (classify.ts) doit savoir, et
 * écriture des propositions. Prend la connexion de l'app ou celle du MCP.
 *
 * Seuls les segments que l'humain n'a pas tranchés sont (re)classés :
 * ni imputés (`timeEntryId`), ni choisis à la main (`manual`), ni écartés
 * à la main (`ignored` sans règle). Rejouable à volonté : une nouvelle
 * règle ou un dépôt relié depuis se répercute au prochain passage.
 */

export async function loadClassifierContext(
  conn: Database,
  userId: string,
  from: Date,
  to: Date,
): Promise<ClassifierContext> {
  const [rules, repos, claude, calendar, open] = await Promise.all([
    conn
      .select({
        id: activityRules.id,
        userId: activityRules.userId,
        scope: activityRules.scope,
        pattern: activityRules.pattern,
        appBundleId: activityRules.appBundleId,
        projectId: activityRules.projectId,
        taskId: activityRules.taskId,
        ignore: activityRules.ignore,
        priority: activityRules.priority,
      })
      .from(activityRules)
      .where(
        and(
          eq(activityRules.active, true),
          or(isNull(activityRules.userId), eq(activityRules.userId, userId)),
        ),
      ),
    conn
      .select({ remote: projectRepos.remote, projectId: projectRepos.projectId })
      .from(projectRepos),
    conn
      .select({
        projectId: claudeCodeActivity.projectId,
        startedAt: claudeCodeActivity.startedAt,
        endedAt: claudeCodeActivity.endedAt,
      })
      .from(claudeCodeActivity)
      .where(
        and(
          eq(claudeCodeActivity.userId, userId),
          isNotNull(claudeCodeActivity.projectId),
          lt(claudeCodeActivity.startedAt, to),
          gt(claudeCodeActivity.endedAt, from),
        ),
      ),
    conn
      .select({
        projectId: timeEntries.projectId,
        startedAt: timeEntries.startAt,
        endedAt: timeEntries.endAt,
      })
      .from(timeEntries)
      .where(
        and(
          eq(timeEntries.userId, userId),
          eq(timeEntries.source, "calendar"),
          isNotNull(timeEntries.projectId),
          lt(timeEntries.startAt, to),
          gt(timeEntries.endAt, from),
        ),
      ),
    conn
      .select({
        id: projects.id,
        name: projects.name,
        entityId: projects.entityId,
        entityName: entities.name,
      })
      .from(projects)
      .leftJoin(entities, eq(entities.id, projects.entityId))
      .where(notInArray(projects.status, [...CLOSED_STATUSES])),
  ]);
  const withProject = <T extends { projectId: string | null }>(rows: T[]) =>
    rows.filter((r): r is T & { projectId: string } => r.projectId !== null);
  return {
    rules,
    repos,
    claudeCode: withProject(claude),
    calendar: withProject(calendar),
    openProjects: open,
  };
}

/** Segments encore à la main du classement automatique. */
function reclassifiable() {
  return and(
    eq(desktopActivity.kind, "active"),
    isNull(desktopActivity.timeEntryId),
    or(
      inArray(desktopActivity.matchStatus, ["suggested", "unmatched"]),
      and(eq(desktopActivity.matchStatus, "ignored"), isNotNull(desktopActivity.ruleId)),
    ),
  );
}

export type ClassifyStats = { suggested: number; unmatched: number; ignored: number };

/**
 * (Re)classe les segments d'un utilisateur sur une période, ou une liste
 * précise (juste après l'ingestion). Les écritures sont groupées par
 * résultat identique : quelques requêtes, pas une par segment.
 */
export async function classifyUserActivity(
  conn: Database,
  userId: string,
  opts: { from: Date; to: Date; ids?: string[] },
): Promise<ClassifyStats> {
  const conds = [
    eq(desktopActivity.userId, userId),
    reclassifiable(),
    lt(desktopActivity.startedAt, opts.to),
    gt(desktopActivity.endedAt, opts.from),
  ];
  if (opts.ids) {
    if (opts.ids.length === 0) return { suggested: 0, unmatched: 0, ignored: 0 };
    conds.push(inArray(desktopActivity.id, opts.ids));
  }
  const rows = await conn
    .select({
      id: desktopActivity.id,
      startedAt: desktopActivity.startedAt,
      endedAt: desktopActivity.endedAt,
      appBundleId: desktopActivity.appBundleId,
      appName: desktopActivity.appName,
      windowTitle: desktopActivity.windowTitle,
      urlHost: desktopActivity.urlHost,
      urlPath: desktopActivity.urlPath,
    })
    .from(desktopActivity)
    .where(and(...conds));
  if (rows.length === 0) return { suggested: 0, unmatched: 0, ignored: 0 };

  const ctx = await loadClassifierContext(conn, userId, opts.from, opts.to);
  const groups = new Map<string, { result: Classification; ids: string[] }>();
  for (const row of rows) {
    const result = classifySegment(row, ctx);
    const key = JSON.stringify(result);
    const g = groups.get(key) ?? { result, ids: [] };
    g.ids.push(row.id);
    groups.set(key, g);
  }

  const stats: ClassifyStats = { suggested: 0, unmatched: 0, ignored: 0 };
  for (const { result, ids } of groups.values()) {
    stats[result.status] += ids.length;
    const values =
      result.status === "suggested"
        ? {
            matchStatus: "suggested" as const,
            projectId: result.projectId,
            taskId: result.taskId,
            ruleId: result.ruleId,
            matchScore: result.score.toFixed(2),
            matchReasons: result.reasons,
          }
        : {
            matchStatus: result.status,
            projectId: null,
            taskId: null,
            ruleId: result.status === "ignored" ? result.ruleId : null,
            matchScore: null,
            matchReasons: result.reasons,
          };
    for (let i = 0; i < ids.length; i += 500) {
      await conn
        .update(desktopActivity)
        .set({ ...values, updatedAt: sql`now()` })
        .where(
          and(
            eq(desktopActivity.userId, userId),
            inArray(desktopActivity.id, ids.slice(i, i + 500)),
          ),
        );
    }
  }
  return stats;
}
