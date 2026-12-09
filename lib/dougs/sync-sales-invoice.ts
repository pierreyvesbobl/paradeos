import { and, eq, ne } from "drizzle-orm";
import { type InvoiceStatus, invoices } from "@/db/schema/invoices";
import type { db } from "@/lib/db/server";
import {
  getDougsSalesInvoice,
  pickDougsHt,
  pickDougsIssuedAt,
  pickDougsPaidAt,
  pickDougsReference,
  pickDougsSalesInvoiceId,
  pickDougsStatus,
  pickDougsTtc,
  pickDougsVat,
} from "@/lib/dougs/client";

type Conn = Awaited<ReturnType<typeof db>>;

export type SyncSalesInvoiceRow = {
  id: string;
  dougsInvoiceId: string;
  status: InvoiceStatus;
};

export type SyncSalesInvoiceOutcome =
  | { kind: "updated"; repointedFrom: string | null }
  /** Le brouillon a été finalisé, mais une autre ligne porte déjà la facture. */
  | { kind: "duplicate"; finalizedId: string; twinId: string };

function toNumeric(n: number | null | undefined): string | null {
  return typeof n === "number" && Number.isFinite(n) ? n.toFixed(2) : null;
}

function toDate(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Rafraîchit le snapshot Dougs d'une facture locale.
 *
 * Un brouillon poussé par Parade OS puis finalisé dans Dougs change d'id :
 * l'ancien reste lisible côté brouillons, figé, avec `salesInvoiceId` vers la
 * facture émise. Sans redirection, la ligne restait sur ce brouillon (« en
 * retard » pour toujours) et le rapprochement, ne reconnaissant pas la
 * facture, en créait une seconde. On remplace donc l'id par celui de la
 * facture, sauf si une autre ligne la porte déjà : c'est alors un doublon à
 * fusionner (`merge_project_milestones`), qu'on signale sans rien toucher.
 */
export async function syncDougsSalesInvoiceRow(
  conn: Conn,
  userId: string,
  row: SyncSalesInvoiceRow,
): Promise<SyncSalesInvoiceOutcome> {
  let fetched = await getDougsSalesInvoice(userId, row.dougsInvoiceId);
  let dougsId = row.dougsInvoiceId;
  let repointedFrom: string | null = null;

  const finalizedId = pickDougsSalesInvoiceId(fetched);
  if (finalizedId && finalizedId !== row.dougsInvoiceId) {
    const [twin] = await conn
      .select({ id: invoices.id })
      .from(invoices)
      .where(and(eq(invoices.dougsInvoiceId, finalizedId), ne(invoices.id, row.id)))
      .limit(1);
    if (twin) {
      // On avance quand même le curseur : sans ça la ligne bloquerait la
      // file du cron (tri par dougs_synced_at) à chaque passage.
      await conn.update(invoices).set({ dougsSyncedAt: new Date() }).where(eq(invoices.id, row.id));
      return { kind: "duplicate", finalizedId, twinId: twin.id };
    }
    fetched = await getDougsSalesInvoice(userId, finalizedId);
    dougsId = finalizedId;
    repointedFrom = row.dougsInvoiceId;
  }

  const paidAt = pickDougsPaidAt(fetched);
  const dougsStatus = pickDougsStatus(fetched);
  const issuedAt = toDate(pickDougsIssuedAt(fetched));
  // Dougs sales-invoice expose paymentStatus: "draft"|"waiting"|"paid"|"late".
  // On considère "paid" peu importe que paidAt soit set ou non.
  const isPaid = (dougsStatus ?? "").toLowerCase() === "paid" || paidAt !== null;
  // Finalisé hors Parade OS : la ligne était encore un brouillon local.
  const emittedNow = repointedFrom !== null && row.status === "draft";

  await conn
    .update(invoices)
    .set({
      dougsInvoiceId: dougsId,
      dougsReference: pickDougsReference(fetched),
      dougsStatus,
      dougsTotalHt: toNumeric(pickDougsHt(fetched)),
      dougsTotalVat: toNumeric(pickDougsVat(fetched)),
      dougsTotalTtc: toNumeric(pickDougsTtc(fetched)),
      dougsIssuedAt: issuedAt,
      dougsPaidAt: toDate(paidAt),
      dougsSyncedAt: new Date(),
      status: isPaid ? "paid" : emittedNow ? "sent" : row.status,
      ...(emittedNow ? { invoicedAt: issuedAt ?? new Date() } : {}),
      // Dougs est la source de vérité pour paid_at : on copie sa valeur
      // (null si Dougs ne l'a pas, visible en UI comme « Payé — date
      // inconnue »). Pas de now() fabriqué, ça masquerait l'écart.
      paidAt: toDate(paidAt),
      updatedAt: new Date(),
    })
    .where(eq(invoices.id, row.id));

  return { kind: "updated", repointedFrom };
}
