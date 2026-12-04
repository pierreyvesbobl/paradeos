import { and, asc, eq, gte, inArray, isNull, lt, ne, or } from "drizzle-orm";
import type { Database } from "@/db/client";
import { desktopActivity } from "@/db/schema/desktop-activity";
import { projectNames } from "@/lib/time/claude-blocks";

/**
 * Blocs de travail tirés des segments de l'app Mac, pour la grille /temps.
 *
 * Les segments arrivent fins (un par fenêtre) ; pour l'humain, une séance
 * est une suite de segments sur le même projet. On fusionne donc les
 * segments consécutifs de même destination (projet proposé, ou « à trier »)
 * tant que le silence entre deux reste sous `DESKTOP_GAP_MS`, puis on
 * absorbe les courtes incursions coincées entre deux morceaux d'un même
 * projet (un coup d'œil à Slack au milieu d'une séance de code) : c'est
 * ce qu'un humain ferait à la main, et cela évite une grille en confettis.
 * Les segments absorbés suivent le bloc quand on l'impute.
 */

export type DesktopBlockSegment = {
  id: string;
  projectId: string | null;
  matchStatus: "suggested" | "unmatched" | "manual" | "ignored";
  startedAt: Date;
  endedAt: Date;
  appName: string | null;
  urlHost: string | null;
  matchReasons: string[] | null;
};

export type DesktopBlock = {
  id: string;
  segmentIds: string[];
  /** Segments Claude Code du même projet recouverts par ce bloc. */
  claudeSegmentIds: string[];
  status: "suggested" | "toSort";
  projectId: string | null;
  projectName: string | null;
  startAt: Date;
  endAt: Date;
  minutes: number;
  /** Les apps ou sites qui pèsent le plus, pour le survol. */
  apps: { label: string; minutes: number }[];
  reasons: string[];
};

export const DESKTOP_GAP_MS = 10 * 60_000;
/** Une incursion plus courte entre deux morceaux d'un même projet est absorbée. */
export const ABSORB_MAX_MS = 3 * 60_000;
/** Sous ce seuil, un bloc isolé ne s'affiche pas dans la grille (il reste au Tri). */
export const MIN_BLOCK_MINUTES = 2;

type Run = { key: string; segs: DesktopBlockSegment[]; start: number; end: number };

function keyOf(s: DesktopBlockSegment): string {
  return s.matchStatus === "unmatched" || !s.projectId ? "sort" : `p:${s.projectId}`;
}

export function mergeDesktopSegments(
  rows: readonly DesktopBlockSegment[],
  names: ReadonlyMap<string, string>,
): DesktopBlock[] {
  const sorted = [...rows].sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
  let runs: Run[] = [];
  for (const s of sorted) {
    const key = keyOf(s);
    const start = s.startedAt.getTime();
    const end = s.endedAt.getTime();
    const last = runs[runs.length - 1];
    if (last && last.key === key && start - last.end <= DESKTOP_GAP_MS) {
      last.segs.push(s);
      last.end = Math.max(last.end, end);
    } else {
      runs.push({ key, segs: [s], start, end });
    }
  }

  // A, incursion courte, A → un seul A.
  let changed = true;
  while (changed) {
    changed = false;
    const next: Run[] = [];
    for (let i = 0; i < runs.length; i++) {
      const prev = next[next.length - 1];
      const cur = runs[i] as Run;
      const after = runs[i + 1];
      if (
        prev &&
        after &&
        prev.key === after.key &&
        prev.key !== "sort" &&
        cur.end - cur.start <= ABSORB_MAX_MS &&
        cur.start - prev.end <= DESKTOP_GAP_MS &&
        after.start - cur.end <= DESKTOP_GAP_MS
      ) {
        prev.segs.push(...cur.segs, ...after.segs);
        prev.end = Math.max(prev.end, after.end);
        i++;
        changed = true;
        continue;
      }
      if (prev && prev.key === cur.key && cur.start - prev.end <= DESKTOP_GAP_MS) {
        prev.segs.push(...cur.segs);
        prev.end = Math.max(prev.end, cur.end);
        changed = true;
        continue;
      }
      next.push(cur);
    }
    runs = next;
  }

  return runs.map((run) => toBlock(run, names));
}

function toBlock(run: Run, names: ReadonlyMap<string, string>): DesktopBlock {
  const segs = [...run.segs].sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
  let covered = 0;
  let lastEnd = Number.NEGATIVE_INFINITY;
  const byLabel = new Map<string, number>();
  const reasons = new Set<string>();
  for (const s of segs) {
    const start = s.startedAt.getTime();
    const end = s.endedAt.getTime();
    covered += Math.max(0, end - Math.max(start, lastEnd));
    lastEnd = Math.max(lastEnd, end);
    const label = s.urlHost?.replace(/^www\./, "") ?? s.appName ?? "App inconnue";
    byLabel.set(label, (byLabel.get(label) ?? 0) + (end - start));
    if (keyOf(s) === run.key) for (const r of s.matchReasons ?? []) reasons.add(r);
  }
  const projectId = run.key.startsWith("p:") ? run.key.slice(2) : null;
  return {
    id: segs[0]?.id ?? run.key,
    segmentIds: segs.map((s) => s.id),
    claudeSegmentIds: [],
    status: projectId ? "suggested" : "toSort",
    projectId,
    projectName: projectId ? (names.get(projectId) ?? null) : null,
    startAt: new Date(run.start),
    endAt: new Date(run.end),
    minutes: Math.round(covered / 60_000),
    apps: [...byLabel.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([label, ms]) => ({ label, minutes: Math.max(1, Math.round(ms / 60_000)) })),
    reasons: [...reasons],
  };
}

type ClaudeLike = {
  segmentIds: string[];
  projectId: string | null;
  startAt: Date;
  endAt: Date;
};

/**
 * Claude Code et l'app Mac voient souvent la même séance : un bloc Claude
 * recouvert par un bloc desktop du même projet est rangé dedans (imputé
 * avec lui), pour ne pas compter deux fois. Les autres restent à part.
 */
export function absorbClaudeBlocks<T extends ClaudeLike>(
  desktop: DesktopBlock[],
  claude: T[],
): { desktop: DesktopBlock[]; claude: T[] } {
  const rest: T[] = [];
  for (const c of claude) {
    const host = c.projectId
      ? desktop.find(
          (d) =>
            d.projectId === c.projectId &&
            d.startAt.getTime() < c.endAt.getTime() &&
            d.endAt.getTime() > c.startAt.getTime(),
        )
      : undefined;
    if (host) host.claudeSegmentIds.push(...c.segmentIds);
    else rest.push(c);
  }
  return { desktop, claude: rest };
}

/** Segments à afficher : non imputés, ni écartés, ni pauses non travaillées. */
function pendingFor(userId: string, start: Date, end: Date) {
  return and(
    eq(desktopActivity.userId, userId),
    isNull(desktopActivity.timeEntryId),
    ne(desktopActivity.matchStatus, "ignored"),
    or(eq(desktopActivity.kind, "active"), eq(desktopActivity.awayVerdict, "worked")),
    gte(desktopActivity.startedAt, start),
    lt(desktopActivity.startedAt, end),
  );
}

export async function fetchDesktopBlocks(
  conn: Database,
  userId: string,
  start: Date,
  end: Date,
): Promise<DesktopBlock[]> {
  const rows = await conn
    .select({
      id: desktopActivity.id,
      projectId: desktopActivity.projectId,
      matchStatus: desktopActivity.matchStatus,
      startedAt: desktopActivity.startedAt,
      endedAt: desktopActivity.endedAt,
      appName: desktopActivity.appName,
      urlHost: desktopActivity.urlHost,
      matchReasons: desktopActivity.matchReasons,
    })
    .from(desktopActivity)
    .where(pendingFor(userId, start, end))
    .orderBy(asc(desktopActivity.startedAt));
  if (rows.length === 0) return [];
  const names = await projectNames(conn, [
    ...new Set(rows.map((r) => r.projectId).filter((id): id is string => !!id)),
  ]);
  return mergeDesktopSegments(rows, names);
}

/** Segments desktop que l'utilisateur peut encore imputer (cf. claimableClaudeSegments). */
export async function claimableDesktopSegments(
  conn: Database,
  userId: string,
  ids: readonly string[],
): Promise<{ id: string; sourceRef: string }[]> {
  if (ids.length === 0) return [];
  return conn
    .select({ id: desktopActivity.id, sourceRef: desktopActivity.sourceRef })
    .from(desktopActivity)
    .where(
      and(
        inArray(desktopActivity.id, [...ids]),
        eq(desktopActivity.userId, userId),
        isNull(desktopActivity.timeEntryId),
      ),
    )
    .orderBy(asc(desktopActivity.startedAt));
}

/** Marque des segments desktop comme imputés dans ce créneau. */
export async function attachDesktopSegments(
  conn: Database,
  ids: readonly string[],
  timeEntryId: string,
): Promise<void> {
  for (let i = 0; i < ids.length; i += 500) {
    await conn
      .update(desktopActivity)
      .set({ timeEntryId, updatedAt: new Date() })
      .where(inArray(desktopActivity.id, ids.slice(i, i + 500)));
  }
}
