import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/db/client";
import { invoices } from "@/db/schema/invoices";
import { projects } from "@/db/schema/projects";
import { linkProjectAsNewMilestone } from "@/lib/actions/invoice-dougs-links";
import { syncDougsSalesInvoiceRow } from "@/lib/dougs/sync-sales-invoice";
import {
  auditProjectMilestones,
  mergeProjectMilestones,
} from "../../app/api/mcp/_milestone-dougs-handlers";
import { updateProjectMilestone } from "../../mcp-server/tools/milestones";
import { createTestDb, seedUser, type TestUser } from "./db";
import { actAs, useTestDb } from "./setup";

/**
 * Brouillon poussé par Parade OS puis finalisé dans Dougs : l'id change.
 * Dougs est simulé — un brouillon finalisé reste lisible côté brouillons,
 * figé (« late »), avec `salesInvoiceId` vers la facture émise.
 */
const uuid = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const DRAFT = uuid(1);
const FINAL = uuid(2);

type Fake = Record<string, unknown> & { id: string };
const finalized = new Map<string, Fake>();
const drafts = new Map<string, Fake>();

vi.mock("@/lib/dougs/client", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/dougs/client")>();
  const notFound = () => new original.DougsApiError("404", 404, "");
  return {
    ...original,
    getDougsSalesInvoice: vi.fn(async (_u: string, id: string) => {
      const hit = finalized.get(id) ?? drafts.get(id);
      if (!hit) throw notFound();
      return hit;
    }),
    findDougsFinalizedSalesInvoice: vi.fn(
      async (_u: string, id: string) => finalized.get(id) ?? null,
    ),
    listDougsSalesInvoices: vi.fn(async () => [...finalized.values()]),
  };
});

let db: Database;
let close: () => Promise<void>;
let admin: TestUser;
let projectId: string;
let otherProjectId: string;

vi.mock("../../mcp-server/db", () => ({ db: () => db }));

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  useTestDb(db);
  admin = await seedUser(db, { role: "admin" });
  actAs(admin);
  const rows = await db
    .insert(projects)
    .values([
      { name: "Echolab", kind: "client" },
      { name: "Moderation IA", kind: "client" },
    ])
    .returning({ id: projects.id });
  projectId = rows[0]?.id as string;
  otherProjectId = rows[1]?.id as string;
});

afterAll(async () => {
  useTestDb(null);
  await close();
});

beforeEach(async () => {
  await db.delete(invoices);
  finalized.clear();
  drafts.clear();
  drafts.set(DRAFT, {
    id: DRAFT,
    salesInvoiceId: FINAL,
    reference: "2026-10-FAC55",
    status: "late",
  });
  finalized.set(FINAL, {
    id: FINAL,
    reference: "2026-10-FAC55",
    status: "paid",
    paidAt: "2026-10-19T00:00:00.000Z",
    issuedAt: "2026-10-14T00:00:00.000Z",
    totalNetAmount: 4000,
  });
});

async function milestone(values: Partial<typeof invoices.$inferInsert>) {
  const [row] = await db
    .insert(invoices)
    .values({
      kind: "milestone",
      brand: "automato",
      projectId,
      label: "Jalon",
      amountHt: "4000",
      ...values,
    })
    .returning();
  if (!row) throw new Error("insert");
  return row;
}

const get = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0];

describe("synchro : brouillon finalisé dans Dougs", () => {
  it("remplace l'id du brouillon par celui de la facture et reprend son statut", async () => {
    const m = await milestone({ label: "Solde 50 %", status: "sent", dougsInvoiceId: DRAFT });
    const out = await syncDougsSalesInvoiceRow(db, admin.id, {
      id: m.id,
      dougsInvoiceId: DRAFT,
      status: "sent",
    });
    expect(out).toEqual({ kind: "updated", repointedFrom: DRAFT });
    expect(await get(m.id)).toMatchObject({
      label: "Solde 50 %",
      dougsInvoiceId: FINAL,
      dougsReference: "2026-10-FAC55",
      dougsStatus: "paid",
      status: "paid",
    });
  });

  it("un jalon resté brouillon localement passe à émis", async () => {
    finalized.set(FINAL, { ...(finalized.get(FINAL) as Fake), status: "waiting", paidAt: null });
    const m = await milestone({ status: "draft", dougsInvoiceId: DRAFT });
    await syncDougsSalesInvoiceRow(db, admin.id, {
      id: m.id,
      dougsInvoiceId: DRAFT,
      status: "draft",
    });
    const row = await get(m.id);
    expect(row).toMatchObject({ status: "sent", dougsInvoiceId: FINAL });
    expect(row?.invoicedAt?.toISOString().slice(0, 10)).toBe("2026-10-14");
  });

  it("doublon déjà formé : signale sans toucher au lien", async () => {
    const stale = await milestone({ status: "sent", dougsInvoiceId: DRAFT });
    const twin = await milestone({ status: "paid", dougsInvoiceId: FINAL });
    const out = await syncDougsSalesInvoiceRow(db, admin.id, {
      id: stale.id,
      dougsInvoiceId: DRAFT,
      status: "sent",
    });
    expect(out).toEqual({ kind: "duplicate", finalizedId: FINAL, twinId: twin.id });
    expect((await get(stale.id))?.dougsInvoiceId).toBe(DRAFT);
  });
});

describe("rapprochement : facture déjà portée par un jalon du projet", () => {
  it("rattache au jalon de même référence au lieu d'en créer un", async () => {
    const m = await milestone({
      label: "Solde 50 %",
      status: "sent",
      dougsInvoiceId: DRAFT,
      dougsReference: "2026-10-FAC55",
    });
    const res = await linkProjectAsNewMilestone({
      projectId,
      dougsIdOrUrl: FINAL,
      detectedPercent: 50,
    });
    expect(res).toMatchObject({ ok: true, data: { milestoneId: m.id } });
    const rows = await db.select().from(invoices).where(eq(invoices.projectId, projectId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ dougsInvoiceId: FINAL, status: "paid", label: "Solde 50 %" });
  });

  it("ne recrée pas un jalon déjà lié à la facture", async () => {
    const m = await milestone({ status: "paid", dougsInvoiceId: FINAL });
    const res = await linkProjectAsNewMilestone({
      projectId,
      dougsIdOrUrl: FINAL,
      detectedPercent: 50,
    });
    expect(res).toMatchObject({ ok: true, data: { milestoneId: m.id } });
    expect(await db.select().from(invoices)).toHaveLength(1);
  });
});

describe("merge_project_milestones", () => {
  async function pair() {
    const keep = await milestone({
      label: "Mois test",
      milestoneType: "solde",
      milestonePercent: 100,
      status: "sent",
      dougsInvoiceId: DRAFT,
      dougsReference: "2026-10-FAC55",
      dougsStatus: "late",
    });
    const remove = await milestone({
      label: "Solde 100 %",
      milestoneType: "acompte",
      milestonePercent: 50,
      status: "paid",
      paidAt: new Date("2026-10-19"),
      dougsInvoiceId: FINAL,
      dougsReference: "2026-10-FAC55",
      dougsStatus: "paid",
      driveFileId: "drive-1",
    });
    return { keep, remove };
  }

  it("aperçu sans confirm, puis fusion : le gardé prend le lien Dougs, garde son libellé", async () => {
    const { keep, remove } = await pair();
    const avoir = await milestone({ kind: "credit_note", cancelsInvoiceId: remove.id });
    const preview = await mergeProjectMilestones(
      { keepId: keep.id, removeId: remove.id },
      { userId: admin.id },
    );
    expect(preview).toMatchObject({
      merged: false,
      result: { dougsInvoiceId: FINAL, label: "Mois test" },
    });
    expect(await get(remove.id)).toBeDefined();

    const done = await mergeProjectMilestones(
      { keepId: keep.id, removeId: remove.id, confirm: true },
      { userId: admin.id },
    );
    expect(done).toMatchObject({ merged: true, deletedId: remove.id });
    expect(await get(remove.id)).toBeUndefined();
    expect(await get(keep.id)).toMatchObject({
      label: "Mois test",
      milestoneType: "solde",
      milestonePercent: 100,
      status: "paid",
      dougsInvoiceId: FINAL,
      dougsStatus: "paid",
      driveFileId: "drive-1",
    });
    expect((await get(keep.id))?.paidAt?.toISOString().slice(0, 10)).toBe("2026-10-19");
    expect((await get(avoir.id))?.cancelsInvoiceId).toBe(keep.id);
  });

  it("refuse le sens inverse : on ne cède pas un lien vers une facture émise", async () => {
    const { keep, remove } = await pair();
    await expect(
      mergeProjectMilestones(
        { keepId: remove.id, removeId: keep.id, confirm: true },
        { userId: admin.id },
      ),
    ).rejects.toThrow(/Inverse keepId et removeId/);
  });

  it("refuse deux projets, deux références ou deux factures réelles", async () => {
    const { keep, remove } = await pair();
    await db.update(invoices).set({ projectId: otherProjectId }).where(eq(invoices.id, keep.id));
    await expect(
      mergeProjectMilestones({ keepId: keep.id, removeId: remove.id }, { userId: admin.id }),
    ).rejects.toThrow(/même projet/);
    await db
      .update(invoices)
      .set({ projectId, dougsReference: "2026-10-FAC99" })
      .where(eq(invoices.id, keep.id));
    await expect(
      mergeProjectMilestones({ keepId: keep.id, removeId: remove.id }, { userId: admin.id }),
    ).rejects.toThrow(/Références Dougs différentes/);
    const OTHER = uuid(3);
    finalized.set(OTHER, { id: OTHER, reference: "2026-10-FAC55" });
    await db
      .update(invoices)
      .set({ dougsReference: "2026-10-FAC55", dougsInvoiceId: OTHER })
      .where(eq(invoices.id, keep.id));
    await expect(
      mergeProjectMilestones({ keepId: keep.id, removeId: remove.id }, { userId: admin.id }),
    ).rejects.toThrow(/factures émises distinctes/);
  });
});

describe("merge_project_milestones : jalon gardé sans référence Dougs", () => {
  async function unreferencedPair(keepDougsId: string | null) {
    const keep = await milestone({
      label: "Mois test",
      status: "sent",
      dougsInvoiceId: keepDougsId,
    });
    const remove = await milestone({
      label: "Solde 100 %",
      status: "paid",
      dougsInvoiceId: FINAL,
      dougsReference: "2026-10-FAC55",
    });
    return { keep, remove };
  }

  it("admis si son id Dougs est introuvable", async () => {
    const { keep, remove } = await unreferencedPair(uuid(7));
    const done = await mergeProjectMilestones(
      { keepId: keep.id, removeId: remove.id, confirm: true },
      { userId: admin.id },
    );
    expect(done).toMatchObject({ merged: true });
    expect(await get(keep.id)).toMatchObject({
      label: "Mois test",
      dougsInvoiceId: FINAL,
      dougsReference: "2026-10-FAC55",
      status: "paid",
    });
  });

  it("refusé si son id désigne une facture émise, ou s'il n'a aucun id", async () => {
    const OTHER = uuid(8);
    finalized.set(OTHER, { id: OTHER, reference: "2026-10-FAC60" });
    const a = await unreferencedPair(OTHER);
    await expect(
      mergeProjectMilestones({ keepId: a.keep.id, removeId: a.remove.id }, { userId: admin.id }),
    ).rejects.toThrow(/désigne une facture émise/);
    const b = await unreferencedPair(null);
    await expect(
      mergeProjectMilestones({ keepId: b.keep.id, removeId: b.remove.id }, { userId: admin.id }),
    ).rejects.toThrow(/ni référence ni identifiant/);
  });
});

describe("audit_project_milestones", () => {
  it("liste les ids inconnus de Dougs et les références partagées, ignore les brouillons", async () => {
    const stale = await milestone({
      status: "sent",
      dougsInvoiceId: DRAFT,
      dougsReference: "2026-10-FAC55",
    });
    await milestone({ status: "paid", dougsInvoiceId: FINAL, dougsReference: "2026-10-FAC55" });
    await milestone({ status: "draft", dougsInvoiceId: uuid(9) });
    const out = await auditProjectMilestones({}, { userId: admin.id });
    expect(out.ok).toBe(false);
    expect(out.unknownDougsId.map((m) => m.id)).toEqual([stale.id]);
    expect(out.sharedReference).toHaveLength(1);
    expect(out.sharedReference[0]?.milestones).toHaveLength(2);
  });
});

describe("update_project_milestone : changer de projet", () => {
  it("permis sur un jalon payé, le reste reste figé", async () => {
    const m = await milestone({ status: "paid", dougsInvoiceId: FINAL });
    const out = await updateProjectMilestone({ id: m.id, projectId: otherProjectId });
    expect(out.projectId).toBe(otherProjectId);
    await expect(updateProjectMilestone({ id: m.id, label: "x" })).rejects.toThrow(/avoir/);
  });
});
