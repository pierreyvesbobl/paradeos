import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { notes } from "@/db/schema/notes";
import { projects } from "@/db/schema/projects";
import { addNote, deleteNote, updateNote } from "../../mcp-server/tools/notes";
import { createTestDb, seedUser, type TestUser } from "./db";
import { actAs, useTestDb } from "./setup";

let db: Database;
let close: () => Promise<void>;
let admin: TestUser;
let member: TestUser;
let projectId: string;

vi.mock("../../mcp-server/db", () => ({ db: () => db }));

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  useTestDb(db);
  admin = await seedUser(db, { role: "admin" });
  member = await seedUser(db, { role: "member" });
  actAs(admin);
  const [p] = await db
    .insert(projects)
    .values({ name: "Projet test", kind: "client" })
    .returning({ id: projects.id });
  if (!p) throw new Error("insert projet");
  projectId = p.id;
});

afterAll(async () => {
  useTestDb(null);
  await close();
});

const ctx = (u: TestUser) => ({ userId: u.id, source: "token" as const });

async function seedNote(author: TestUser) {
  const row = await addNote(
    { subjectType: "project", subjectId: projectId, content: "Premier jet", title: "Brouillon" },
    ctx(author),
  );
  if (!row) throw new Error("insert note");
  return row.id;
}

describe("update_note / delete_note (MCP)", () => {
  it("patch partiel : seuls les champs fournis changent, title null efface", async () => {
    const id = await seedNote(member);
    const updated = await updateNote(
      { id, content: "Version relue", kind: "call", occurredAt: "2026-11-18T10:00:00+01:00" },
      ctx(member),
    );
    expect(updated).toMatchObject({
      id,
      title: "Brouillon",
      content: "Version relue",
      kind: "call",
    });
    expect(updated?.occurredAt.toISOString()).toBe("2026-11-18T09:00:00.000Z");

    const cleared = await updateNote({ id, title: null }, ctx(member));
    expect(cleared?.title).toBeNull();
    expect(cleared?.content).toBe("Version relue");
  });

  it("un autre membre ne peut ni modifier ni supprimer, un admin si", async () => {
    const id = await seedNote(member);
    const other = await seedUser(db, { role: "member" });

    await expect(updateNote({ id, content: "pirate" }, ctx(other))).rejects.toThrow(/auteur/);
    await expect(deleteNote({ id, confirm: true }, ctx(other))).rejects.toThrow(/auteur/);
    expect(await db.select().from(notes).where(eq(notes.id, id))).toHaveLength(1);

    const byAdmin = await updateNote({ id, title: "Relu par l'admin" }, ctx(admin));
    expect(byAdmin?.title).toBe("Relu par l'admin");
  });

  it("sans confirm : aperçu sans suppression ; avec confirm : la note part", async () => {
    const id = await seedNote(member);

    const preview = await deleteNote({ id }, ctx(member));
    expect(preview).toMatchObject({ preview: true, id, title: "Brouillon", attachments: 0 });
    expect(await db.select().from(notes).where(eq(notes.id, id))).toHaveLength(1);

    const gone = await deleteNote({ id, confirm: true }, ctx(member));
    expect(gone).toMatchObject({ deleted: true, id });
    expect(await db.select().from(notes).where(eq(notes.id, id))).toHaveLength(0);
  });

  it("refuse un patch vide et un sujet à moitié renseigné", async () => {
    const id = await seedNote(member);
    await expect(updateNote({ id }, ctx(member))).rejects.toThrow(/au moins un champ/);
    await expect(updateNote({ id, subjectType: "task" }, ctx(member))).rejects.toThrow(
      /vont ensemble/,
    );
  });
});
