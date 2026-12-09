import { and, desc, eq, ilike } from "drizzle-orm";
import { z } from "zod";
import { invoices } from "../../db/schema/invoices";
import { projects } from "../../db/schema/projects";
import { brandTemplateFor } from "../../lib/billing/brand-templates";
import type { UserContext } from "../context";
import { db } from "../db";

/**
 * Jalons de facturation d'un projet (factures `kind=milestone`), même
 * logique que la section « Jalons de facturation » de la fiche projet.
 *
 * Garde-fous : un jalon émis (`sent`) ou payé (`paid`) est une facture
 * légale — on n'en change plus le montant ni le libellé, et on ne le
 * supprime pas (c'est un avoir qu'il faut). Un brouillon déjà poussé
 * dans Dougs reste modifiable ici, mais le brouillon Dougs ne suit pas :
 * la réponse le signale.
 */

const milestoneTypeEnum = z.enum(["acompte", "intermediaire", "solde"]);
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date attendue au format YYYY-MM-DD.");

const TYPE_LABELS: Record<z.infer<typeof milestoneTypeEnum>, string> = {
  acompte: "Acompte",
  intermediaire: "Jalon intermédiaire",
  solde: "Solde",
};

const round2 = (n: number) => Math.round(n * 100) / 100;

type Conn = ReturnType<typeof db>;

/**
 * Base de calcul des pourcentages, comme la fiche projet : total HT du
 * devis Dougs s'il existe, sinon montant du deal, sinon budget.
 */
async function projectValueHt(conn: Conn, projectId: string): Promise<number | null> {
  const [quote] = await conn
    .select({ total: invoices.dougsTotalHt })
    .from(invoices)
    .where(and(eq(invoices.projectId, projectId), eq(invoices.kind, "quote")))
    .limit(1);
  if (quote?.total != null && Number(quote.total) > 0) return Number(quote.total);
  const [p] = await conn
    .select({ value: projects.valueAmount, budget: projects.budgetAmount })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  const v = Number(p?.value ?? p?.budget ?? 0);
  return v > 0 ? v : null;
}

async function resolveProject(
  conn: Conn,
  args: { projectId?: string; projectName?: string },
): Promise<{ id: string; name: string; ownerId: string | null }> {
  if (!args.projectId && !args.projectName)
    throw new Error("Fournis `projectId` ou `projectName`.");
  const [p] = await conn
    .select({ id: projects.id, name: projects.name, ownerId: projects.ownerId })
    .from(projects)
    .where(
      args.projectId
        ? eq(projects.id, args.projectId)
        : ilike(projects.name, `%${args.projectName}%`),
    )
    .orderBy(desc(projects.updatedAt))
    .limit(1);
  if (!p) throw new Error(`Projet introuvable : ${args.projectId ?? args.projectName}.`);
  return p;
}

async function loadMilestone(conn: Conn, id: string) {
  const [row] = await conn.select().from(invoices).where(eq(invoices.id, id)).limit(1);
  if (row?.kind !== "milestone") throw new Error(`Jalon introuvable : ${id}.`);
  return row;
}

function view(row: typeof invoices.$inferSelect) {
  return {
    id: row.id,
    projectId: row.projectId,
    type: row.milestoneType,
    label: row.label,
    percent: row.milestonePercent,
    amountHt: Number(row.amountHt),
    vatRate: Number(row.vatRate),
    status: row.status,
    dueDate: row.dueDate,
    notes: row.notes,
    dougsInvoiceId: row.dougsInvoiceId,
    dougsReference: row.dougsReference,
  };
}

/** Montant + pourcentage à stocker à partir de ce que l'appelant donne. */
function resolveAmount(
  input: { percent?: number | null; amountHt?: number },
  base: number | null,
): { amountHt: number; percent: number | null } {
  if (input.amountHt !== undefined) {
    return { amountHt: round2(input.amountHt), percent: input.percent ?? null };
  }
  if (input.percent != null) {
    if (!base) {
      throw new Error(
        "Le projet n'a ni devis Dougs, ni montant, ni budget : impossible de convertir un pourcentage. Donne `amountHt`.",
      );
    }
    return { amountHt: round2((base * input.percent) / 100), percent: input.percent };
  }
  throw new Error("Donne `percent` ou `amountHt`.");
}

// ---------- add_project_milestone ----------

export const addProjectMilestoneSchema = z.object({
  projectId: z.string().uuid().optional(),
  /** Recherche fuzzy sur le nom si `projectId` absent. */
  projectName: z.string().optional(),
  type: milestoneTypeEnum,
  /** Défaut : « Acompte 40 % », « Solde 60 % »… d'après type et pourcentage. */
  label: z.string().trim().min(1).max(200).optional(),
  /** Pourcentage du projet (devis Dougs, sinon montant, sinon budget). */
  percent: z.number().int().min(1).max(100).optional(),
  /** Montant HT en €. L'emporte sur le calcul depuis `percent`. */
  amountHt: z.number().positive().optional(),
  vatRate: z.number().min(0).max(1).optional(),
  dueDate: dateSchema.optional(),
  notes: z.string().trim().max(5000).optional(),
});

export async function addProjectMilestone(
  args: z.infer<typeof addProjectMilestoneSchema>,
  ctx: UserContext,
) {
  const conn = db();
  const project = await resolveProject(conn, args);
  const { amountHt, percent } = resolveAmount(args, await projectValueHt(conn, project.id));
  const label =
    args.label ??
    (percent != null ? `${TYPE_LABELS[args.type]} ${percent} %` : TYPE_LABELS[args.type]);

  const [row] = await conn
    .insert(invoices)
    .values({
      kind: "milestone",
      brand: "automato",
      projectId: project.id,
      label,
      amountHt: amountHt.toFixed(2),
      vatRate: String(args.vatRate ?? brandTemplateFor("automato").defaultVatRate),
      status: "draft",
      milestoneType: args.type,
      milestonePercent: percent,
      dueDate: args.dueDate ?? null,
      notes: args.notes ?? null,
      assignedTo: project.ownerId,
      createdBy: ctx.userId,
    })
    .returning();
  if (!row) throw new Error("Création du jalon échouée.");
  return {
    ...view(row),
    projectName: project.name,
    nextStep:
      "Brouillon Paradeos seulement : `push_project_milestone_invoice` le pousse dans Dougs.",
  };
}

// ---------- update_project_milestone ----------

export const updateProjectMilestoneSchema = z.object({
  id: z.string().uuid(),
  type: milestoneTypeEnum.optional(),
  label: z.string().trim().min(1).max(200).optional(),
  /** Recalcule le montant depuis la valeur du projet ; `null` = montant libre. */
  percent: z.number().int().min(1).max(100).nullable().optional(),
  amountHt: z.number().positive().optional(),
  vatRate: z.number().min(0).max(1).optional(),
  /** `null` efface l'échéance. */
  dueDate: dateSchema.nullable().optional(),
  /** `null` efface la note. */
  notes: z.string().trim().max(5000).nullable().optional(),
  /**
   * Rattache le jalon à un autre projet. Permis même émis ou payé : ça ne
   * touche ni la facture ni Dougs, seulement le classement côté Parade OS.
   */
  projectId: z.string().uuid().optional(),
});

/** Champs qui changent la facture elle-même — figés une fois émise. */
const BILLING_FIELDS = ["type", "label", "percent", "amountHt", "vatRate"] as const;

export async function updateProjectMilestone(args: z.infer<typeof updateProjectMilestoneSchema>) {
  const conn = db();
  const row = await loadMilestone(conn, args.id);

  const touchesBilling = BILLING_FIELDS.filter((f) => args[f] !== undefined);
  if (touchesBilling.length > 0 && row.status !== "draft") {
    throw new Error(
      `Jalon « ${row.label} » déjà ${row.status === "paid" ? "payé" : "émis"} : ${touchesBilling.join(", ")} ne peuvent plus changer. Pour corriger une facture émise, il faut un avoir.`,
    );
  }

  const patch: Partial<typeof invoices.$inferInsert> = {};
  if (args.type !== undefined) patch.milestoneType = args.type;
  if (args.label !== undefined) patch.label = args.label;
  if (args.vatRate !== undefined) patch.vatRate = String(args.vatRate);
  if (args.dueDate !== undefined) patch.dueDate = args.dueDate;
  if (args.notes !== undefined) patch.notes = args.notes;
  if (args.projectId !== undefined && args.projectId !== row.projectId) {
    const target = await resolveProject(conn, { projectId: args.projectId });
    patch.projectId = target.id;
  }
  const projectId = patch.projectId ?? row.projectId;
  if (args.amountHt !== undefined || args.percent != null) {
    const base = projectId ? await projectValueHt(conn, projectId) : null;
    const resolved = resolveAmount({ amountHt: args.amountHt, percent: args.percent }, base);
    patch.amountHt = resolved.amountHt.toFixed(2);
    patch.milestonePercent = resolved.percent;
  } else if (args.percent === null) {
    patch.milestonePercent = null;
  }
  if (Object.keys(patch).length === 0)
    throw new Error("Rien à modifier : fournis au moins un champ.");

  const [updated] = await conn
    .update(invoices)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(invoices.id, args.id))
    .returning();
  if (!updated) throw new Error(`Jalon introuvable : ${args.id}.`);

  const dougsStale = touchesBilling.length > 0 && !!row.dougsInvoiceId;
  return {
    ...view(updated),
    ...(dougsStale
      ? {
          warning:
            "Ce jalon a déjà un brouillon Dougs, qui n'a pas changé : mets-le à jour avec `update_dougs_invoice_draft`.",
        }
      : {}),
  };
}

// ---------- delete_project_milestone ----------

export const deleteProjectMilestoneSchema = z.object({
  id: z.string().uuid(),
  /** Sans `confirm` : aperçu seulement, rien n'est supprimé. */
  confirm: z.boolean().optional(),
});

export async function deleteProjectMilestone(args: z.infer<typeof deleteProjectMilestoneSchema>) {
  const conn = db();
  const row = await loadMilestone(conn, args.id);
  if (row.status !== "draft") {
    throw new Error(
      `Jalon « ${row.label} » déjà ${row.status === "paid" ? "payé" : "émis"} : on ne supprime pas une facture émise, il faut un avoir.`,
    );
  }
  const dougsNote = row.dougsInvoiceId
    ? `Le brouillon Dougs ${row.dougsReference ?? row.dougsInvoiceId} reste dans Dougs : à supprimer là-bas.`
    : null;

  if (args.confirm !== true) {
    return {
      deleted: false,
      milestone: view(row),
      impact: dougsNote ?? "Brouillon Paradeos seulement, rien côté Dougs.",
      nextStep: "Montre ceci à l'utilisateur ; sur son accord, rappelle avec confirm=true.",
    };
  }

  await conn.delete(invoices).where(eq(invoices.id, args.id));
  return {
    deleted: true,
    id: row.id,
    label: row.label,
    ...(dougsNote ? { warning: dougsNote } : {}),
  };
}
