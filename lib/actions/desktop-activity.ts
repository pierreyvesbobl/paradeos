"use server";

import { and, eq, gte, inArray, isNull, lt, or } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { activityAppPrivacy, activityRules, desktopActivity } from "@/db/schema/desktop-activity";
import { timeEntries } from "@/db/schema/time-entries";
import { action } from "@/lib/actions/action";
import { getUserRole } from "@/lib/auth/admin";
import { db } from "@/lib/db/server";
import {
  absorbClaudeBlocks,
  attachDesktopSegments,
  claimableDesktopSegments,
  fetchDesktopBlocks,
} from "@/lib/desktop/blocks";
import { classifyUserActivity } from "@/lib/desktop/classify-db";
import { DAY_RE, parisDayBounds } from "@/lib/desktop/day";
import { attachClaudeSegments, fetchClaudeBlocks } from "@/lib/time/claude-blocks";

/**
 * Gestes de l'humain sur l'activité de l'app Mac : valider (ou rouvrir)
 * une journée, trier à la main, poser des règles, régler la confidentialité.
 * Toujours sur ses propres segments, admins compris.
 */

/** Au-delà, la journée ne peut pas être validée : il reste trop à trier. */
export const MAX_UNSORTED_MINUTES = 5;
/** Fenêtre rejouée après une nouvelle règle ou un tri manuel. */
const RECLASSIFY_DAYS = 30;

const daySchema = z.object({ date: z.string().regex(DAY_RE, "Date invalide.") });

function revalidate() {
  revalidatePath("/temps");
  revalidatePath("/");
}

/**
 * Transforme les blocs proposés d'une journée en créneaux réalisés
 * (`source = 'desktop'`), en y rangeant les blocs Claude Code du même
 * projet. Refuse tant qu'il reste plus de 5 min à trier : valider, c'est
 * dire « ma journée est juste ».
 */
export const validateDesktopDay = action(daySchema, async ({ input, user }) => {
  const conn = await db();
  const { start, end } = parisDayBounds(input.date);
  const [desktopBlocks, claudeBlocks] = await Promise.all([
    fetchDesktopBlocks(conn, user.id, start, end),
    fetchClaudeBlocks(conn, user.id, start, end),
  ]);
  const { desktop } = absorbClaudeBlocks(desktopBlocks, claudeBlocks);
  const toSort = desktop
    .filter((b) => b.status === "toSort")
    .reduce((sum, b) => sum + b.minutes, 0);
  if (toSort > MAX_UNSORTED_MINUTES) {
    throw new Error(`Il reste ${toSort} min à trier avant de valider la journée.`);
  }

  let created = 0;
  let minutes = 0;
  for (const block of desktop) {
    if (block.status !== "suggested" || !block.projectId) continue;
    const claimed = await claimableDesktopSegments(conn, user.id, block.segmentIds);
    if (claimed.length === 0) continue;
    const [row] = await conn
      .insert(timeEntries)
      .values({
        userId: user.id,
        kind: "actual",
        startAt: block.startAt,
        endAt: block.endAt,
        title: block.projectName,
        projectId: block.projectId,
        source: "desktop",
        sourceRef: claimed[0]?.sourceRef ?? null,
      })
      .returning({ id: timeEntries.id });
    if (!row) continue;
    await attachDesktopSegments(
      conn,
      claimed.map((s) => s.id),
      row.id,
    );
    await attachClaudeSegments(conn, block.claudeSegmentIds, row.id);
    created++;
    minutes += block.minutes;
  }
  revalidate();
  return { created, minutes };
});

/**
 * Rouvre une journée : supprime ses créneaux `desktop`. Les segments
 * redeviennent « à valider » (FK `set null`), le tri et les règles restent.
 */
export const reopenDesktopDay = action(daySchema, async ({ input, user }) => {
  const conn = await db();
  const { start, end } = parisDayBounds(input.date);
  const deleted = await conn
    .delete(timeEntries)
    .where(
      and(
        eq(timeEntries.userId, user.id),
        eq(timeEntries.source, "desktop"),
        gte(timeEntries.startAt, start),
        lt(timeEntries.startAt, end),
      ),
    )
    .returning({ id: timeEntries.id });
  revalidate();
  return { deleted: deleted.length };
});

const assignSchema = z.object({
  segmentIds: z.array(z.uuid()).min(1).max(5000),
  /** Null : écarter (hors travail). */
  projectId: z.uuid().nullable(),
});

/** Tri à la main : le classement automatique ne touchera plus ces segments. */
export const assignDesktopSegments = action(assignSchema, async ({ input, user }) => {
  const conn = await db();
  let updated = 0;
  for (let i = 0; i < input.segmentIds.length; i += 500) {
    const rows = await conn
      .update(desktopActivity)
      .set({
        projectId: input.projectId,
        taskId: null,
        ruleId: null,
        matchStatus: input.projectId ? "manual" : "ignored",
        matchScore: null,
        matchReasons: input.projectId ? ["choisi à la main"] : null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(desktopActivity.userId, user.id),
          isNull(desktopActivity.timeEntryId),
          inArray(desktopActivity.id, input.segmentIds.slice(i, i + 500)),
        ),
      )
      .returning({ id: desktopActivity.id });
    updated += rows.length;
  }
  revalidate();
  return { updated };
});

const ruleSchema = z
  .object({
    scope: z.enum(["app", "title_contains", "title_starts", "url_host", "url_prefix"]),
    pattern: z.string().trim().min(1).max(300),
    appBundleId: z.string().trim().max(200).nullish(),
    projectId: z.uuid().nullable(),
    ignore: z.boolean().default(false),
    /** Règle d'équipe (admins) plutôt que personnelle. */
    team: z.boolean().default(false),
  })
  .refine((r) => r.ignore || r.projectId, { message: "Choisis un projet.", path: ["projectId"] });

/** Pose une règle, puis rejoue le classement des 30 derniers jours (les siens). */
export const createActivityRule = action(ruleSchema, async ({ input, user }) => {
  if (input.team && (await getUserRole(user.id)) !== "admin") {
    throw new Error("Seul un admin pose une règle d'équipe.");
  }
  const conn = await db();
  const [rule] = await conn
    .insert(activityRules)
    .values({
      userId: input.team ? null : user.id,
      scope: input.scope,
      pattern: input.pattern,
      appBundleId: input.appBundleId ?? null,
      projectId: input.ignore ? null : input.projectId,
      ignore: input.ignore,
      createdBy: user.id,
    })
    .returning({ id: activityRules.id });
  const now = Date.now();
  const stats = await classifyUserActivity(conn, user.id, {
    from: new Date(now - RECLASSIFY_DAYS * 86_400_000),
    to: new Date(now + 86_400_000),
  });
  revalidate();
  return { id: rule?.id, reclassified: stats };
});

const ruleIdSchema = z.object({ id: z.uuid() });

/** Supprime une règle à soi (ou d'équipe pour un admin), puis rejoue. */
export const deleteActivityRule = action(ruleIdSchema, async ({ input, user }) => {
  const conn = await db();
  const admin = (await getUserRole(user.id)) === "admin";
  const deleted = await conn
    .delete(activityRules)
    .where(
      and(
        eq(activityRules.id, input.id),
        admin
          ? or(eq(activityRules.userId, user.id), isNull(activityRules.userId))
          : eq(activityRules.userId, user.id),
      ),
    )
    .returning({ id: activityRules.id });
  if (deleted.length === 0) throw new Error("Règle introuvable.");
  const now = Date.now();
  await classifyUserActivity(conn, user.id, {
    from: new Date(now - RECLASSIFY_DAYS * 86_400_000),
    to: new Date(now + 86_400_000),
  });
  revalidate();
  return { deleted: deleted.length };
});

const privacySchema = z.object({
  appBundleId: z.string().trim().min(1).max(200),
  appName: z.string().trim().max(200).nullish(),
  level: z.enum(["full", "anonymous", "excluded"]),
});

/**
 * Niveau de capture d'une app. Passer une app en anonyme ou exclue efface
 * aussi ce qui a déjà été capté d'elle (titre et URL, ou le segment entier
 * s'il n'est pas encore imputé).
 */
export const setAppPrivacy = action(
  privacySchema,
  async ({ input, user }) => {
    const conn = await db();
    await conn
      .insert(activityAppPrivacy)
      .values({
        userId: user.id,
        appBundleId: input.appBundleId,
        appName: input.appName ?? null,
        level: input.level,
      })
      .onConflictDoUpdate({
        target: [activityAppPrivacy.userId, activityAppPrivacy.appBundleId],
        set: { level: input.level, appName: input.appName ?? null, updatedAt: new Date() },
      });
    if (input.level !== "full") {
      const mine = and(
        eq(desktopActivity.userId, user.id),
        eq(desktopActivity.appBundleId, input.appBundleId),
      );
      await conn
        .update(desktopActivity)
        .set({ windowTitle: null, urlHost: null, urlPath: null, updatedAt: new Date() })
        .where(mine);
      if (input.level === "excluded") {
        await conn.delete(desktopActivity).where(and(mine, isNull(desktopActivity.timeEntryId)));
      }
    }
    revalidatePath("/settings/integrations");
    revalidate();
    return { level: input.level };
  },
  { allowViewer: true },
);
