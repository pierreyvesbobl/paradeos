import { eq, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import {
  activityAppPrivacy,
  desktopActivity,
  desktopDevices,
  type NewDesktopActivity,
} from "@/db/schema/desktop-activity";
import type { DesktopIngestPayload } from "@/lib/schemas/desktop-activity";
import { type ClassifyStats, classifyUserActivity } from "./classify-db";
import { applyPrivacy, type PrivacyLevel } from "./privacy";

export type IngestResult =
  | { ok: true; accepted: number; dropped: number; classified: ClassifyStats }
  | { ok: false; status: 403; error: string };

/**
 * Enregistre un lot de segments poussé par l'app Mac, puis classe les
 * nouveaux. Idempotent : l'app renvoie le segment ouvert à chaque envoi en
 * étendant `endedAt`, l'upsert sur (user, sourceRef) le réécrit.
 *
 * Les niveaux de confidentialité sont réappliqués ici même si l'app les
 * applique déjà : une app pas encore synchronisée ne doit rien faire fuiter.
 */
export async function ingestDesktopActivity(
  conn: Database,
  userId: string,
  payload: DesktopIngestPayload,
): Promise<IngestResult> {
  const { device, segments } = payload;

  const [existing] = await conn
    .select({ userId: desktopDevices.userId })
    .from(desktopDevices)
    .where(eq(desktopDevices.id, device.id))
    .limit(1);
  if (existing && existing.userId !== userId) {
    return { ok: false, status: 403, error: "Cet appareil est rattaché à un autre compte." };
  }
  await conn
    .insert(desktopDevices)
    .values({
      id: device.id,
      userId,
      name: device.name ?? null,
      appVersion: device.appVersion ?? null,
    })
    .onConflictDoUpdate({
      target: desktopDevices.id,
      set: {
        name: device.name ?? null,
        appVersion: device.appVersion ?? null,
        lastSeenAt: sql`now()`,
      },
    });

  if (segments.length === 0) {
    return {
      ok: true,
      accepted: 0,
      dropped: 0,
      classified: { suggested: 0, unmatched: 0, ignored: 0 },
    };
  }

  const privacyRows = await conn
    .select({ appBundleId: activityAppPrivacy.appBundleId, level: activityAppPrivacy.level })
    .from(activityAppPrivacy)
    .where(eq(activityAppPrivacy.userId, userId));
  const privacy = new Map<string, PrivacyLevel>(
    privacyRows.map((r) => [r.appBundleId.toLowerCase(), r.level]),
  );

  const rows: NewDesktopActivity[] = [];
  // Dans un même lot, le dernier envoi d'un segment l'emporte.
  const seen = new Set<string>();
  let dropped = 0;
  for (const s of [...segments].reverse()) {
    const sourceRef = `${device.id}:${s.ref}`;
    if (seen.has(sourceRef)) continue;
    seen.add(sourceRef);
    const level = s.appBundleId ? privacy.get(s.appBundleId.toLowerCase()) : undefined;
    const fields = applyPrivacy(s, level);
    if (!fields) {
      dropped++;
      continue;
    }
    const chosen = s.kind === "away" && s.awayVerdict === "worked" && s.projectId;
    rows.push({
      userId,
      deviceId: device.id,
      sourceRef,
      startedAt: new Date(s.startedAt),
      endedAt: new Date(s.endedAt),
      kind: s.kind,
      awayVerdict: s.awayVerdict ?? null,
      ...fields,
      ...(chosen ? { projectId: s.projectId, matchStatus: "manual" as const } : {}),
    });
  }
  if (rows.length === 0) {
    return {
      ok: true,
      accepted: 0,
      dropped,
      classified: { suggested: 0, unmatched: 0, ignored: 0 },
    };
  }

  const ids: string[] = [];
  for (let i = 0; i < rows.length; i += 200) {
    const inserted = await conn
      .insert(desktopActivity)
      .values(rows.slice(i, i + 200))
      .onConflictDoUpdate({
        target: [desktopActivity.userId, desktopActivity.sourceRef],
        set: {
          startedAt: sql`excluded.started_at`,
          endedAt: sql`excluded.ended_at`,
          kind: sql`excluded.kind`,
          awayVerdict: sql`coalesce(excluded.away_verdict, ${desktopActivity.awayVerdict})`,
          appBundleId: sql`excluded.app_bundle_id`,
          appName: sql`excluded.app_name`,
          windowTitle: sql`excluded.window_title`,
          urlHost: sql`excluded.url_host`,
          urlPath: sql`excluded.url_path`,
          // Un choix humain arrivé avec ce lot l'emporte ; sinon on garde l'existant.
          projectId: sql`case when excluded.match_status = 'manual' then excluded.project_id else ${desktopActivity.projectId} end`,
          matchStatus: sql`case when excluded.match_status = 'manual' then excluded.match_status else ${desktopActivity.matchStatus} end`,
          updatedAt: sql`now()`,
        },
      })
      .returning({ id: desktopActivity.id });
    ids.push(...inserted.map((r) => r.id));
  }

  const starts = rows.map((r) => (r.startedAt as Date).getTime());
  const ends = rows.map((r) => (r.endedAt as Date).getTime());
  const classified = await classifyUserActivity(conn, userId, {
    from: new Date(Math.min(...starts) - 60 * 60_000),
    to: new Date(Math.max(...ends) + 60 * 60_000),
    ids,
  });
  return { ok: true, accepted: rows.length, dropped, classified };
}

/** Appareils de l'utilisateur, pour la section Réglages. */
export async function listUserDevices(conn: Database, userId: string) {
  return conn.select().from(desktopDevices).where(eq(desktopDevices.userId, userId));
}
