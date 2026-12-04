import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "@/db/client";
import { activityAppPrivacy, activityRules, desktopActivity } from "@/db/schema/desktop-activity";
import { projectRepos } from "@/db/schema/project-repos";
import { projects } from "@/db/schema/projects";
import { classifyUserActivity } from "@/lib/desktop/classify-db";
import { dayMinutes } from "@/lib/desktop/config";
import { ingestDesktopActivity } from "@/lib/desktop/ingest";
import { createTestDb, seedUser, type TestUser } from "./db";
import { actAs, useTestDb } from "./setup";

let db: Database;
let close: () => Promise<void>;
let actor: TestUser;
let other: TestUser;
let paradeos: string;

const at = (h: number, min = 0) => new Date(Date.UTC(2026, 11, 4, h, min)).toISOString();
const device = { id: crypto.randomUUID(), name: "MacBook de test", appVersion: "0.1.0" };

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  useTestDb(db);
  actor = await seedUser(db, { role: "member" });
  other = await seedUser(db, { role: "member" });
  actAs(actor);
  const [p] = await db
    .insert(projects)
    .values({
      name: "Mise en place de Parade OS",
      kind: "client",
      status: "active",
      billingType: "hourly",
      hourlyRate: "100",
    })
    .returning({ id: projects.id });
  paradeos = p?.id ?? "";
  await db
    .insert(projectRepos)
    .values({ remote: "github.com/parade/paradeos", projectId: paradeos });
});

afterAll(async () => {
  useTestDb(null);
  await close();
});

async function rows() {
  return db.select().from(desktopActivity).where(eq(desktopActivity.userId, actor.id));
}

describe("ingestion de l'app Mac", () => {
  it("enregistre, classe et reste idempotente quand le segment ouvert s'étend", async () => {
    const segment = {
      ref: "1",
      startedAt: at(8),
      endedAt: at(8, 5),
      kind: "active" as const,
      appBundleId: "com.google.Chrome",
      appName: "Google Chrome",
      windowTitle: "Pull requests · parade/paradeos",
      urlHost: "github.com",
      urlPath: "/parade/paradeos/pulls",
    };
    const first = await ingestDesktopActivity(db, actor.id, { device, segments: [segment] });
    expect(first).toMatchObject({ ok: true, accepted: 1, classified: { suggested: 1 } });

    const again = await ingestDesktopActivity(db, actor.id, {
      device,
      segments: [{ ...segment, endedAt: at(8, 20) }],
    });
    expect(again.ok).toBe(true);
    const saved = await rows();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ matchStatus: "suggested", projectId: paradeos });
    expect(saved[0]?.endedAt.toISOString()).toBe(at(8, 20));
    expect(saved[0]?.matchReasons).toEqual(["dépôt GitHub relié"]);
  });

  it("applique la confidentialité : exclue par défaut, anonyme sur réglage", async () => {
    await db.insert(activityAppPrivacy).values({
      userId: actor.id,
      appBundleId: "com.tinyspeck.slackmacgap",
      level: "anonymous",
    });
    const res = await ingestDesktopActivity(db, actor.id, {
      device,
      segments: [
        {
          ref: "2",
          startedAt: at(9),
          endedAt: at(9, 2),
          kind: "active",
          appBundleId: "com.1password.1password",
          windowTitle: "Coffre",
        },
        {
          ref: "3",
          startedAt: at(9, 2),
          endedAt: at(9, 9),
          kind: "active",
          appBundleId: "com.tinyspeck.slackmacgap",
          appName: "Slack",
          windowTitle: "DM secret",
        },
      ],
    });
    expect(res).toMatchObject({ ok: true, accepted: 1, dropped: 1 });
    const slack = (await rows()).find((r) => r.sourceRef.endsWith(":3"));
    expect(slack).toMatchObject({ appName: "Slack", windowTitle: null, urlHost: null });
  });

  it("refuse un appareil rattaché à un autre compte", async () => {
    const res = await ingestDesktopActivity(db, other.id, { device, segments: [] });
    expect(res).toMatchObject({ ok: false, status: 403 });
  });

  it("garde le projet choisi au retour de pause, que le classement ne touche plus", async () => {
    await ingestDesktopActivity(db, actor.id, {
      device,
      segments: [
        {
          ref: "4",
          startedAt: at(10),
          endedAt: at(10, 30),
          kind: "away",
          awayVerdict: "worked",
          projectId: paradeos,
        },
      ],
    });
    const away = (await rows()).find((r) => r.sourceRef.endsWith(":4"));
    expect(away).toMatchObject({
      matchStatus: "manual",
      projectId: paradeos,
      awayVerdict: "worked",
    });
  });

  it("une nouvelle règle se répercute au reclassement", async () => {
    await ingestDesktopActivity(db, actor.id, {
      device,
      segments: [
        {
          ref: "5",
          startedAt: at(11),
          endedAt: at(11, 15),
          kind: "active",
          appBundleId: "com.figma.Desktop",
          appName: "Figma",
          windowTitle: "Maquettes v3",
        },
      ],
    });
    expect((await rows()).find((r) => r.sourceRef.endsWith(":5"))?.matchStatus).toBe("unmatched");

    await db.insert(activityRules).values({
      userId: actor.id,
      scope: "app",
      pattern: "com.figma.desktop",
      projectId: paradeos,
    });
    const stats = await classifyUserActivity(db, actor.id, {
      from: new Date(at(0)),
      to: new Date(at(23)),
    });
    expect(stats.suggested).toBeGreaterThanOrEqual(2);
    expect((await rows()).find((r) => r.sourceRef.endsWith(":5"))).toMatchObject({
      matchStatus: "suggested",
      projectId: paradeos,
      matchReasons: ["règle"],
    });
  });

  it("résume la journée par état", async () => {
    const m = await dayMinutes(db, actor.id, "2026-12-04");
    // 20 (GitHub) + 7 (Slack, à trier) + 30 (pause travaillée) + 15 (Figma)
    expect(m.tracked).toBe(72);
    expect(m.toSort).toBe(7);
    expect(m.suggested).toBe(65);
  });
});
