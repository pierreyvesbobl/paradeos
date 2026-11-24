import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "@/db/client";
import { meetings } from "@/db/schema/meetings";
import { updateMeetingTitle } from "@/lib/actions/meetings";
import { createTestDb, seedUser, type TestUser } from "./db";
import { actAs, useTestDb } from "./setup";

let db: Database;
let close: () => Promise<void>;
let actor: TestUser;

async function createMeeting(title: string) {
  const [m] = await db
    .insert(meetings)
    .values({ title, transcript: "…", status: "extracted", createdBy: actor.id })
    .returning({ id: meetings.id });
  if (!m) throw new Error("insert meeting");
  return m.id;
}

async function titleOf(id: string) {
  const [row] = await db
    .select({ title: meetings.title })
    .from(meetings)
    .where(eq(meetings.id, id));
  return row?.title;
}

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  useTestDb(db);
  actor = await seedUser(db, { role: "admin", fullName: "Pierre-Yves Sage" });
  actAs(actor);
});

afterAll(async () => {
  useTestDb(null);
  await close();
});

describe("renommer une réunion", () => {
  it("enregistre le nouveau titre, nettoyé des espaces", async () => {
    const id = await createMeeting("2026-11-20 - Transcript Meet.txt");
    const res = await updateMeetingTitle({ meetingId: id, title: "  Point hebdo GpasPlus  " });
    expect(res.ok).toBe(true);
    expect(await titleOf(id)).toBe("Point hebdo GpasPlus");
  });

  it("refuse un titre vide", async () => {
    const id = await createMeeting("Kick-off");
    const res = await updateMeetingTitle({ meetingId: id, title: "   " });
    expect(res.ok).toBe(false);
    expect(await titleOf(id)).toBe("Kick-off");
  });

  it("signale une réunion introuvable", async () => {
    const res = await updateMeetingTitle({
      meetingId: "00000000-0000-4000-8000-000000000000",
      title: "Fantôme",
    });
    expect(res.ok).toBe(false);
  });
});
