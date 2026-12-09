import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { invoices } from "@/db/schema/invoices";
import { projects } from "@/db/schema/projects";
import {
  addProjectMilestone,
  deleteProjectMilestone,
  updateProjectMilestone,
} from "../../mcp-server/tools/milestones";
import { createTestDb, seedUser, type TestUser } from "./db";
import { actAs, useTestDb } from "./setup";

let db: Database;
let close: () => Promise<void>;
let admin: TestUser;
let projectId: string;
let bareProjectId: string;

vi.mock("../../mcp-server/db", () => ({ db: () => db }));

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  useTestDb(db);
  admin = await seedUser(db, { role: "admin" });
  actAs(admin);
  const [p] = await db
    .insert(projects)
    .values({
      name: "Refonte site Jalons",
      kind: "client",
      valueAmount: "10000",
      ownerId: admin.id,
    })
    .returning({ id: projects.id });
  const [bare] = await db
    .insert(projects)
    .values({ name: "Projet sans montant", kind: "client" })
    .returning({ id: projects.id });
  if (!p || !bare) throw new Error("insert projets");
  projectId = p.id;
  bareProjectId = bare.id;
});

afterAll(async () => {
  useTestDb(null);
  await close();
});

const ctx = () => ({ userId: admin.id, source: "token" as const });

describe("jalons de facturation (MCP)", () => {
  it("ajoute un jalon en % du projet, libellé et responsable par défaut", async () => {
    const m = await addProjectMilestone(
      { projectName: "jalons", type: "acompte", percent: 40 },
      ctx(),
    );
    expect(m).toMatchObject({
      projectId,
      type: "acompte",
      label: "Acompte 40 %",
      percent: 40,
      amountHt: 4000,
      vatRate: 0.2,
      status: "draft",
    });
    const [row] = await db.select().from(invoices).where(eq(invoices.id, m.id));
    expect(row).toMatchObject({ kind: "milestone", brand: "automato", assignedTo: admin.id });
  });

  it("le devis Dougs sert de base quand il existe", async () => {
    const [p] = await db
      .insert(projects)
      .values({ name: "Projet avec devis", kind: "client", valueAmount: "1000" })
      .returning({ id: projects.id });
    if (!p) throw new Error("insert");
    await db
      .insert(invoices)
      .values({ kind: "quote", projectId: p.id, label: "Devis", dougsTotalHt: "5000" });
    const m = await addProjectMilestone({ projectId: p.id, type: "solde", percent: 60 }, ctx());
    expect(m.amountHt).toBe(3000);
  });

  it("montant libre, et % refusé sans base de calcul", async () => {
    const m = await addProjectMilestone(
      { projectId: bareProjectId, type: "intermediaire", amountHt: 1234.567 },
      ctx(),
    );
    expect(m).toMatchObject({ amountHt: 1234.57, percent: null, label: "Jalon intermédiaire" });
    await expect(
      addProjectMilestone({ projectId: bareProjectId, type: "solde", percent: 50 }, ctx()),
    ).rejects.toThrow(/pourcentage/);
  });

  it("modifie un brouillon : % recalcule le montant, null passe en montant libre", async () => {
    const m = await addProjectMilestone({ projectId, type: "solde", percent: 60 }, ctx());
    const up = await updateProjectMilestone({ id: m.id, percent: 50, label: "Solde 50 %" });
    expect(up).toMatchObject({ amountHt: 5000, percent: 50, label: "Solde 50 %" });
    expect(up).not.toHaveProperty("warning");
    const free = await updateProjectMilestone({ id: m.id, percent: null, dueDate: "2027-01-31" });
    expect(free).toMatchObject({ amountHt: 5000, percent: null, dueDate: "2027-01-31" });
  });

  it("brouillon déjà dans Dougs : modifié ici, avec avertissement", async () => {
    const m = await addProjectMilestone({ projectId, type: "acompte", amountHt: 500 }, ctx());
    await db.update(invoices).set({ dougsInvoiceId: "dg-1" }).where(eq(invoices.id, m.id));
    const up = await updateProjectMilestone({ id: m.id, amountHt: 600 });
    expect(up.amountHt).toBe(600);
    expect(up.warning).toMatch(/update_dougs_invoice_draft/);
  });

  it("jalon émis : échéance et note seulement, pas de suppression", async () => {
    const m = await addProjectMilestone({ projectId, type: "acompte", amountHt: 700 }, ctx());
    await db.update(invoices).set({ status: "sent" }).where(eq(invoices.id, m.id));
    await expect(updateProjectMilestone({ id: m.id, amountHt: 800 })).rejects.toThrow(/avoir/);
    const up = await updateProjectMilestone({ id: m.id, dueDate: "2027-02-15", notes: "relancé" });
    expect(up).toMatchObject({ dueDate: "2027-02-15", notes: "relancé", amountHt: 700 });
    await expect(deleteProjectMilestone({ id: m.id, confirm: true })).rejects.toThrow(/avoir/);
  });

  it("suppression en deux temps", async () => {
    const m = await addProjectMilestone({ projectId, type: "solde", amountHt: 900 }, ctx());
    const preview = await deleteProjectMilestone({ id: m.id });
    expect(preview).toMatchObject({ deleted: false });
    expect(await db.select().from(invoices).where(eq(invoices.id, m.id))).toHaveLength(1);
    const done = await deleteProjectMilestone({ id: m.id, confirm: true });
    expect(done).toMatchObject({ deleted: true });
    expect(await db.select().from(invoices).where(eq(invoices.id, m.id))).toHaveLength(0);
  });

  it("refuse un id qui n'est pas un jalon et un appel vide", async () => {
    const [q] = await db
      .insert(invoices)
      .values({ kind: "quote", projectId, label: "Devis" })
      .returning({ id: invoices.id });
    if (!q) throw new Error("insert");
    await expect(updateProjectMilestone({ id: q.id, label: "x" })).rejects.toThrow(/introuvable/);
    await expect(deleteProjectMilestone({ id: q.id })).rejects.toThrow(/introuvable/);
    const m = await addProjectMilestone({ projectId, type: "acompte", amountHt: 100 }, ctx());
    await expect(updateProjectMilestone({ id: m.id })).rejects.toThrow(/Rien à modifier/);
  });
});
