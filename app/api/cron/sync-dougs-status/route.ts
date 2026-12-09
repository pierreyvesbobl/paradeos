/**
 * Cron quotidien : tire le statut + montants finaux des invoices Dougs
 * liées et met à jour le snapshot Paradeos sur la table `invoices`.
 *
 * Auth : `Authorization: Bearer <CRON_SECRET>` (Vercel le pose auto).
 * Limitations Vercel Hobby : 1 exécution/jour max (cf. vercel.json).
 */

import { and, desc, eq, isNotNull, ne, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { dougsSessions } from "@/db/schema/dougs";
import { invoices } from "@/db/schema/invoices";
import { cronResponse, cronUnauthorized } from "@/lib/cron/auth";
import { db } from "@/lib/db/server";
import {
  DougsApiError,
  DougsAuthError,
  getDougsQuote,
  pickDougsHt,
  pickDougsIssuedAt,
  pickDougsReference,
  pickDougsStatus,
  pickDougsTtc,
  pickDougsVat,
} from "@/lib/dougs/client";
import { syncDougsSalesInvoiceRow } from "@/lib/dougs/sync-sales-invoice";

/**
 * Traitement par lots : chaque run ne prend que les N devis et N
 * factures les moins récemment synchronisés (`dougs_synced_at asc nulls
 * first`), donc un run interrompu ne repart jamais de zéro et la queue
 * finit toujours par être atteinte. 40 + 40 appels × (8 s timeout max
 * + 150 ms) tiennent dans les 300 s même en cas de lenteur Dougs.
 */
const BATCH_SIZE = 40;
export const maxDuration = 300;
export const dynamic = "force-dynamic";

function toNumeric(n: number | null | undefined): string | null {
  return typeof n === "number" && Number.isFinite(n) ? n.toFixed(2) : null;
}

function toDate(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

async function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Mapping Dougs status → invoice_status local pour les devis. Doit
 * rester cohérent avec linkProjectQuoteToDougs et push_project_quote (MCP).
 */
function mapDougsQuoteStatus(dougs: string | null): "draft" | "sent" | "accepted" | "refused" {
  switch ((dougs ?? "").toUpperCase()) {
    case "ACCEPTED":
      return "accepted";
    case "REFUSED":
      return "refused";
    case "DRAFT":
      return "draft";
    default:
      return "sent"; // PENDING ou inconnu
  }
}

type Stats = {
  quotesChecked: number;
  quotesUpdated: number;
  invoicesChecked: number;
  invoicesUpdated: number;
  /** Brouillons finalisés dans Dougs, redirigés vers la facture émise. */
  invoicesRepointed: number;
  /** Brouillons finalisés dont la facture est déjà portée par une autre ligne. */
  duplicates: string[];
  errors: string[];
};

async function syncForUser(userId: string, stats: Stats): Promise<void> {
  const conn = await db();

  // 1) Devis (kind='quote', tant que pas REFUSED).
  const quotes = await conn
    .select({
      id: invoices.id,
      dougsQuoteId: invoices.dougsQuoteId,
      dougsStatus: invoices.dougsStatus,
    })
    .from(invoices)
    .where(
      and(
        eq(invoices.kind, "quote"),
        isNotNull(invoices.dougsQuoteId),
        ne(invoices.dougsStatus, "REFUSED"),
      ),
    )
    .orderBy(sql`${invoices.dougsSyncedAt} asc nulls first`)
    .limit(BATCH_SIZE);

  for (const q of quotes) {
    if (!q.dougsQuoteId) continue;
    if (q.dougsStatus === "REFUSED") continue;
    stats.quotesChecked++;
    try {
      const quote = await getDougsQuote(userId, q.dougsQuoteId);
      const newDougsStatus = pickDougsStatus(quote);
      await conn
        .update(invoices)
        .set({
          dougsReference: pickDougsReference(quote),
          dougsStatus: newDougsStatus,
          dougsTotalHt: toNumeric(pickDougsHt(quote)),
          dougsTotalVat: toNumeric(pickDougsVat(quote)),
          dougsTotalTtc: toNumeric(pickDougsTtc(quote)),
          dougsIssuedAt: toDate(pickDougsIssuedAt(quote)),
          dougsSyncedAt: new Date(),
          // Sync le status local avec Dougs (avant : on stockait juste
          // dougs_status sans aligner le local, donc un devis ACCEPTED
          // sur Dougs restait status='sent' côté Paradeos et n'apparaissait
          // pas dans la vue Devis signés).
          status: mapDougsQuoteStatus(newDougsStatus),
          updatedAt: new Date(),
        })
        .where(eq(invoices.id, q.id));
      stats.quotesUpdated++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "unknown";
      stats.errors.push(`quote ${q.id}: ${msg}`);
      if (err instanceof DougsAuthError) return;
    }
    await sleep(150);
  }

  // 2) Factures (kind ≠ quote, status ≠ paid, dougs_invoice_id set).
  const inv = await conn
    .select({
      id: invoices.id,
      dougsInvoiceId: invoices.dougsInvoiceId,
      status: invoices.status,
    })
    .from(invoices)
    .where(and(isNotNull(invoices.dougsInvoiceId), ne(invoices.status, "paid")))
    .orderBy(sql`${invoices.dougsSyncedAt} asc nulls first`)
    .limit(BATCH_SIZE);

  for (const r of inv) {
    if (!r.dougsInvoiceId) continue;
    stats.invoicesChecked++;
    try {
      const out = await syncDougsSalesInvoiceRow(conn, userId, {
        id: r.id,
        dougsInvoiceId: r.dougsInvoiceId,
        status: r.status,
      });
      if (out.kind === "duplicate") {
        stats.duplicates.push(
          `invoice ${r.id}: brouillon finalisé en ${out.finalizedId}, déjà porté par ${out.twinId}`,
        );
      } else {
        stats.invoicesUpdated++;
        if (out.repointedFrom) stats.invoicesRepointed++;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "unknown";
      stats.errors.push(`invoice ${r.id}: ${msg}`);
      if (err instanceof DougsAuthError) return;
      if (err instanceof DougsApiError) continue;
    }
    await sleep(150);
  }
}

export async function GET(request: Request) {
  const unauthorized = cronUnauthorized(request);
  if (unauthorized) return unauthorized;

  const stats: Stats = {
    quotesChecked: 0,
    quotesUpdated: 0,
    invoicesChecked: 0,
    invoicesUpdated: 0,
    invoicesRepointed: 0,
    duplicates: [],
    errors: [],
  };

  try {
    const conn = await db();
    // Les factures n'ont pas de propriétaire : une seule session Dougs
    // (la plus récente) sert à tout synchroniser. Boucler sur toutes les
    // sessions interrogerait N fois les mêmes factures.
    const [session] = await conn
      .select({ userId: dougsSessions.userId })
      .from(dougsSessions)
      .orderBy(desc(dougsSessions.updatedAt))
      .limit(1);
    if (session) await syncForUser(session.userId, stats);
    return cronResponse({ ...stats, failed: stats.errors.length });
  } catch (err) {
    console.error("[cron sync-dougs-status]", err);
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "unknown",
        ...stats,
      },
      { status: 500 },
    );
  }
}
