import { and, eq, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { invoices } from "../../../db/schema/invoices";
import { projects } from "../../../db/schema/projects";
import { db } from "../../../lib/db/server";
import { findDougsFinalizedSalesInvoice, listDougsSalesInvoices } from "../../../lib/dougs/client";

/**
 * Nettoyage des jalons en double nés d'un brouillon finalisé dans Dougs
 * (cf. `lib/dougs/sync-sales-invoice.ts`) : le jalon d'origine garde l'id
 * du brouillon, un second jalon a été créé sur la facture émise. Ces outils
 * vivent côté Next parce qu'ils interrogent Dougs.
 */

type Invoice = typeof invoices.$inferSelect;

function brief(row: Invoice) {
  return {
    id: row.id,
    label: row.label,
    type: row.milestoneType,
    percent: row.milestonePercent,
    amountHt: Number(row.amountHt),
    status: row.status,
    dougsInvoiceId: row.dougsInvoiceId,
    dougsReference: row.dougsReference,
    paidAt: row.paidAt,
  };
}

async function loadMilestone(id: string): Promise<Invoice> {
  const conn = await db();
  const [row] = await conn.select().from(invoices).where(eq(invoices.id, id)).limit(1);
  if (row?.kind !== "milestone") throw new Error(`Jalon introuvable : ${id}.`);
  return row;
}

// ---------- merge_project_milestones ----------

export const mergeProjectMilestonesSchema = z.object({
  /** Jalon conservé : garde son libellé, son type et son pourcentage. */
  keepId: z.string().uuid(),
  /** Jalon supprimé : cède son lien Dougs (id, référence, statut, paiement). */
  removeId: z.string().uuid(),
  /** Sans `confirm` : aperçu seulement, rien n'est modifié. */
  confirm: z.boolean().optional(),
});

/**
 * Fusionne deux jalons qui désignent la même facture Dougs.
 *
 * Garde-fous : même projet, même référence Dougs (ou aucune sur le jalon
 * gardé, si son id Dougs est mort) ; le jalon supprimé pointe
 * vers une facture émise bien réelle, et l'id que le jalon gardé abandonne
 * n'en désigne aucune (brouillon finalisé, ou supprimé). Ainsi la fusion ne
 * peut jamais faire perdre le lien vers une vraie facture.
 */
export async function mergeProjectMilestones(
  args: z.infer<typeof mergeProjectMilestonesSchema>,
  ctx: { userId: string },
) {
  if (args.keepId === args.removeId) throw new Error("keepId et removeId sont identiques.");
  const keep = await loadMilestone(args.keepId);
  const remove = await loadMilestone(args.removeId);

  if (keep.projectId !== remove.projectId) {
    throw new Error(
      "Les deux jalons ne sont pas sur le même projet. Déplace d'abord l'un d'eux (`update_project_milestone` avec projectId).",
    );
  }
  // Un jalon gardé sans référence (brouillon jamais numéroté de notre côté)
  // est admis si son id Dougs ne désigne plus aucune facture : vérifié plus
  // bas, avec les autres garde-fous Dougs.
  const keepUnreferenced = !keep.dougsReference;
  if (keepUnreferenced && !keep.dougsInvoiceId) {
    throw new Error(
      "Le jalon gardé n'a ni référence ni identifiant Dougs : rien ne prouve que c'est la même facture.",
    );
  }
  if (
    !remove.dougsReference ||
    (!keepUnreferenced && keep.dougsReference !== remove.dougsReference)
  ) {
    throw new Error(
      `Références Dougs différentes (${keep.dougsReference ?? "aucune"} / ${remove.dougsReference ?? "aucune"}) : ce ne sont pas deux copies de la même facture.`,
    );
  }
  if (!remove.dougsInvoiceId)
    throw new Error("Le jalon à supprimer n'a pas de lien Dougs à céder.");

  const target = await findDougsFinalizedSalesInvoice(ctx.userId, remove.dougsInvoiceId);
  if (!target) {
    throw new Error(
      `Le jalon à supprimer pointe vers ${remove.dougsInvoiceId}, qui n'est pas une facture émise dans Dougs : c'est sans doute l'autre jalon qu'il faut garder. Inverse keepId et removeId.`,
    );
  }
  if (keep.dougsInvoiceId && keep.dougsInvoiceId !== remove.dougsInvoiceId) {
    const keepLive = await findDougsFinalizedSalesInvoice(ctx.userId, keep.dougsInvoiceId);
    if (keepLive) {
      throw new Error(
        keepUnreferenced
          ? `Le jalon gardé n'a pas de référence Dougs et son identifiant ${keep.dougsInvoiceId} désigne une facture émise : rien ne prouve que c'est la même que ${remove.dougsReference}.`
          : `Les deux jalons pointent vers des factures émises distinctes (${keep.dougsInvoiceId} et ${remove.dougsInvoiceId}) : pas de fusion possible.`,
      );
    }
  }

  const merged = {
    ...brief(keep),
    status: remove.status,
    dougsInvoiceId: remove.dougsInvoiceId,
    dougsReference: remove.dougsReference,
    paidAt: remove.paidAt,
  };

  if (args.confirm !== true) {
    return {
      merged: false,
      keep: brief(keep),
      remove: brief(remove),
      result: merged,
      nextStep: "Montre ceci à l'utilisateur ; sur son accord, rappelle avec confirm=true.",
    };
  }

  const conn = await db();
  await conn.transaction(async (tx) => {
    // Un avoir qui annulait le jalon supprimé annule désormais le gardé.
    await tx
      .update(invoices)
      .set({ cancelsInvoiceId: keep.id, updatedAt: new Date() })
      .where(eq(invoices.cancelsInvoiceId, remove.id));
    await tx.delete(invoices).where(eq(invoices.id, remove.id));
    await tx
      .update(invoices)
      .set({
        status: remove.status,
        invoicedAt: remove.invoicedAt ?? keep.invoicedAt,
        paidAt: remove.paidAt,
        dueDate: remove.dueDate ?? keep.dueDate,
        dougsInvoiceId: remove.dougsInvoiceId,
        dougsReference: remove.dougsReference,
        dougsStatus: remove.dougsStatus,
        dougsTotalHt: remove.dougsTotalHt,
        dougsTotalVat: remove.dougsTotalVat,
        dougsTotalTtc: remove.dougsTotalTtc,
        dougsIssuedAt: remove.dougsIssuedAt,
        dougsPaidAt: remove.dougsPaidAt,
        dougsSyncedAt: remove.dougsSyncedAt,
        // Le PDF classé dans le Drive est celui de la vraie facture.
        driveFileId: remove.driveFileId ?? keep.driveFileId,
        driveFiledAt: remove.driveFiledAt ?? keep.driveFiledAt,
        driveFilingError: remove.driveFileId ? null : keep.driveFilingError,
        updatedAt: new Date(),
      })
      .where(eq(invoices.id, keep.id));
  });

  return { merged: true, deletedId: remove.id, milestone: merged };
}

// ---------- audit_project_milestones ----------

export const auditProjectMilestonesSchema = z.object({
  projectId: z.string().uuid().optional(),
});

/** Toutes les factures émises (et avoirs) de Dougs, par pages. */
async function finalizedDougsIds(userId: string): Promise<Set<string>> {
  const ids = new Set<string>();
  const limit = 200;
  for (let offset = 0; offset < 10_000; offset += limit) {
    const page = await listDougsSalesInvoices(userId, { limit, offset });
    for (const i of page) ids.add(i.id);
    if (page.length < limit) break;
  }
  return ids;
}

/**
 * Jalons dont l'id Dougs ne désigne aucune facture émise (hors brouillons
 * locaux, légitimement liés à un brouillon Dougs), et références Dougs
 * portées par plusieurs jalons.
 */
export async function auditProjectMilestones(
  args: z.infer<typeof auditProjectMilestonesSchema>,
  ctx: { userId: string },
) {
  const conn = await db();
  const conds = [eq(invoices.kind, "milestone"), isNotNull(invoices.dougsInvoiceId)];
  if (args.projectId) conds.push(eq(invoices.projectId, args.projectId));
  const rows = await conn
    .select({ row: invoices, projectName: projects.name })
    .from(invoices)
    .leftJoin(projects, eq(projects.id, invoices.projectId))
    .where(and(...conds));

  const live = await finalizedDougsIds(ctx.userId);
  const line = (r: (typeof rows)[number]) => ({
    ...brief(r.row),
    projectId: r.row.projectId,
    projectName: r.projectName,
  });

  const unknownDougsId = rows
    .filter((r) => r.row.status !== "draft" && !live.has(r.row.dougsInvoiceId ?? ""))
    .map(line);

  const byRef = new Map<string, typeof rows>();
  for (const r of rows) {
    const ref = r.row.dougsReference;
    if (!ref) continue;
    byRef.set(ref, [...(byRef.get(ref) ?? []), r]);
  }
  const sharedReference = [...byRef.entries()]
    .filter(([, group]) => group.length > 1)
    .map(([reference, group]) => ({ reference, milestones: group.map(line) }));

  return {
    checked: rows.length,
    unknownDougsId,
    sharedReference,
    ok: unknownDougsId.length === 0 && sharedReference.length === 0,
    hint:
      unknownDougsId.length + sharedReference.length > 0
        ? "Pour chaque référence partagée : `merge_project_milestones` (keepId = le jalon au bon libellé, removeId = celui qui pointe vers la facture émise), avec aperçu d'abord."
        : undefined,
  };
}
