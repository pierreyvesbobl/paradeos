import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { meetingParticipants } from "@/db/schema/meeting-participants";
import { meetings } from "@/db/schema/meetings";
import { projects } from "@/db/schema/projects";
import { createMeeting, updateMeeting } from "../../mcp-server/tools/meetings";
import { createTestDb, seedUser, type TestUser } from "./db";
import { actAs, useTestDb } from "./setup";

let db: Database;
let close: () => Promise<void>;
let admin: TestUser;
let projectId: string;

vi.mock("../../mcp-server/db", () => ({ db: () => db }));

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  useTestDb(db);
  admin = await seedUser(db, { role: "admin" });
  actAs(admin);
  const [p] = await db
    .insert(projects)
    .values({ name: "Projet réunion", kind: "client" })
    .returning({ id: projects.id });
  if (!p) throw new Error("insert projet");
  projectId = p.id;
});

afterAll(async () => {
  useTestDb(null);
  await close();
});

const ctx = () => ({ userId: admin.id, source: "token" as const });

async function seedMeeting() {
  const m = await createMeeting(
    {
      title: "Point hebdo",
      transcript: "Transcript assez long pour passer la validation.",
      occurredAt: "2026-12-01",
      participants: [{ displayName: "Alice" }, { displayName: "Bob" }],
    },
    ctx(),
  );
  return m.id;
}

describe("update_meeting (MCP)", () => {
  it("patch partiel : champs fournis seulement, transcript intact", async () => {
    const id = await seedMeeting();
    const out = await updateMeeting(
      { id, title: "Point hebdo #2", projectId, summary: "## Résumé", occurredAt: "2026-12-02" },
      ctx(),
    );
    expect(out).toMatchObject({
      id,
      title: "Point hebdo #2",
      projectId,
      projectName: "Projet réunion",
      summary: "## Résumé",
      sourceLabel: "MCP",
    });
    const [row] = await db.select().from(meetings).where(eq(meetings.id, id));
    expect(row?.transcript).toContain("Transcript assez long");
    expect(row?.occurredAt?.toISOString().slice(0, 10)).toBe("2026-12-02");
  });

  it("null détache le projet et efface résumé / provenance", async () => {
    const id = await seedMeeting();
    await updateMeeting({ id, projectId, summary: "x" }, ctx());
    const out = await updateMeeting(
      { id, projectId: null, summary: null, sourceLabel: null },
      ctx(),
    );
    expect(out).toMatchObject({ projectId: null, summary: null, sourceLabel: null });
  });

  it("ajoute et retire des participants", async () => {
    const id = await seedMeeting();
    const rows = await db
      .select({ id: meetingParticipants.id, name: meetingParticipants.displayName })
      .from(meetingParticipants)
      .where(eq(meetingParticipants.meetingId, id));
    const bob = rows.find((r) => r.name === "Bob");
    if (!bob) throw new Error("Bob absent");
    const out = await updateMeeting(
      { id, removeParticipantIds: [bob.id], addParticipants: [{ userId: admin.id }] },
      ctx(),
    );
    expect(out.participants).toHaveLength(2);
    expect(out.participants.some((p) => p.id === bob.id)).toBe(false);
  });

  it("refuse un appel vide, une réunion ou un projet inconnus", async () => {
    const id = await seedMeeting();
    await expect(updateMeeting({ id }, ctx())).rejects.toThrow(/Rien à modifier/);
    await expect(
      updateMeeting({ id: "00000000-0000-4000-8000-000000000000", title: "x" }, ctx()),
    ).rejects.toThrow(/introuvable/);
    await expect(
      updateMeeting({ id, projectId: "00000000-0000-4000-8000-000000000000" }, ctx()),
    ).rejects.toThrow(/Projet introuvable/);
  });
});
