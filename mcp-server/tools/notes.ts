import { and, count, desc, eq, gte, ilike, lte, or } from "drizzle-orm";
import { z } from "zod";
import { noteAttachments } from "../../db/schema/note-attachments";
import { notes } from "../../db/schema/notes";
import { users } from "../../db/schema/users";
import { removeNoteAttachmentObjects } from "../../lib/notes/attachments-storage";
import type { UserContext } from "../context";
import { db } from "../db";
import { DEFAULT_LIMIT } from "./shared";

const noteSubjectType = z.enum(["entity", "contact", "opportunity", "project", "task"]);
const noteKind = z.enum(["memo", "call", "meeting", "message"]);

export const addNoteSchema = z.object({
  subjectType: noteSubjectType,
  subjectId: z.string().uuid(),
  content: z.string().min(1).max(20_000),
  title: z.string().max(200).optional(),
  kind: noteKind.optional(),
});

export async function addNote(args: z.infer<typeof addNoteSchema>, ctx: UserContext) {
  const conn = db();
  const [row] = await conn
    .insert(notes)
    .values({
      title: args.title ?? null,
      content: args.content,
      kind: args.kind ?? "memo",
      subjectType: args.subjectType,
      subjectId: args.subjectId,
      authorId: ctx.userId,
    })
    .returning({ id: notes.id });
  return row;
}

export const listNotesSchema = z.object({
  subjectType: noteSubjectType.optional(),
  subjectId: z.string().uuid().optional(),
  kind: noteKind.optional(),
  authorId: z.string().uuid().optional(),
  mine: z.boolean().optional(),
  search: z.string().optional(),
  since: z.string().optional(),
  until: z.string().optional(),
  limit: z.number().int().positive().max(200).optional(),
});

export async function listNotes(args: z.infer<typeof listNotesSchema>, ctx: UserContext) {
  const conn = db();
  const conds = [];
  if (args.subjectType) conds.push(eq(notes.subjectType, args.subjectType));
  if (args.subjectId) conds.push(eq(notes.subjectId, args.subjectId));
  if (args.kind) conds.push(eq(notes.kind, args.kind));
  if (args.authorId) conds.push(eq(notes.authorId, args.authorId));
  if (args.mine) conds.push(eq(notes.authorId, ctx.userId));
  if (args.search) {
    const like = `%${args.search}%`;
    const o = or(ilike(notes.title, like), ilike(notes.content, like));
    if (o) conds.push(o);
  }
  if (args.since) conds.push(gte(notes.occurredAt, new Date(args.since)));
  if (args.until) conds.push(lte(notes.occurredAt, new Date(args.until)));

  return conn
    .select({
      id: notes.id,
      title: notes.title,
      content: notes.content,
      kind: notes.kind,
      subjectType: notes.subjectType,
      subjectId: notes.subjectId,
      occurredAt: notes.occurredAt,
      authorId: notes.authorId,
      authorName: users.fullName,
      createdAt: notes.createdAt,
      updatedAt: notes.updatedAt,
    })
    .from(notes)
    .leftJoin(users, eq(users.id, notes.authorId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(notes.occurredAt))
    .limit(args.limit ?? DEFAULT_LIMIT);
}

export const getNoteSchema = z.object({ id: z.string().uuid() });

export async function getNote(args: z.infer<typeof getNoteSchema>) {
  const conn = db();
  const [row] = await conn
    .select({
      id: notes.id,
      title: notes.title,
      content: notes.content,
      kind: notes.kind,
      subjectType: notes.subjectType,
      subjectId: notes.subjectId,
      occurredAt: notes.occurredAt,
      authorId: notes.authorId,
      authorName: users.fullName,
      createdAt: notes.createdAt,
      updatedAt: notes.updatedAt,
    })
    .from(notes)
    .leftJoin(users, eq(users.id, notes.authorId))
    .where(eq(notes.id, args.id))
    .limit(1);
  return row ?? null;
}

/**
 * Même règle que les Server Actions (`lib/actions/notes.ts`) : une note est
 * signée par son auteur, seul lui ou un admin peut la réécrire ou la
 * supprimer. Les autres la lisent.
 */
async function requireNoteAuthorOrAdmin(noteId: string, ctx: UserContext) {
  const conn = db();
  const [row] = await conn
    .select({
      id: notes.id,
      title: notes.title,
      content: notes.content,
      authorId: notes.authorId,
      subjectType: notes.subjectType,
      subjectId: notes.subjectId,
    })
    .from(notes)
    .where(eq(notes.id, noteId))
    .limit(1);
  if (!row) throw new Error("Note introuvable.");
  if (row.authorId !== ctx.userId) {
    const [me] = await conn
      .select({ role: users.role })
      .from(users)
      .where(eq(users.id, ctx.userId))
      .limit(1);
    if (me?.role !== "admin") {
      throw new Error("Seul l'auteur de la note (ou un admin) peut la modifier.");
    }
  }
  return row;
}

export const updateNoteSchema = z.object({
  id: z.string().uuid(),
  title: z.string().max(200).nullable().optional(),
  content: z.string().min(1).max(20_000).optional(),
  kind: noteKind.optional(),
  subjectType: noteSubjectType.optional(),
  subjectId: z.string().uuid().optional(),
  /** Date métier (ISO 8601). */
  occurredAt: z.string().datetime({ offset: true }).optional(),
});

/**
 * Patch partiel : seuls les champs fournis changent, `title: null` efface le
 * titre. Déplacer la note exige `subjectType` et `subjectId` ensemble. Les
 * mentions @prénom ne sont pas réindexées ici (pas d'e-mail de notification
 * depuis le MCP).
 */
export async function updateNote(args: z.infer<typeof updateNoteSchema>, ctx: UserContext) {
  const current = await requireNoteAuthorOrAdmin(args.id, ctx);
  if ((args.subjectType === undefined) !== (args.subjectId === undefined)) {
    throw new Error("subjectType et subjectId vont ensemble.");
  }

  const patch: Partial<typeof notes.$inferInsert> = {};
  if (args.title !== undefined) patch.title = args.title;
  if (args.content !== undefined) patch.content = args.content;
  if (args.kind !== undefined) patch.kind = args.kind;
  if (args.subjectType !== undefined && args.subjectId !== undefined) {
    patch.subjectType = args.subjectType;
    patch.subjectId = args.subjectId;
  }
  if (args.occurredAt !== undefined) patch.occurredAt = new Date(args.occurredAt);
  if (Object.keys(patch).length === 0) {
    throw new Error("Rien à modifier : fournis au moins un champ.");
  }

  const conn = db();
  await conn
    .update(notes)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(notes.id, current.id));
  return getNote({ id: current.id });
}

export const deleteNoteSchema = z.object({
  id: z.string().uuid(),
  /** `true` = supprime. Absent ou `false` = aperçu de ce qui partirait. */
  confirm: z.boolean().optional(),
});

/**
 * Deux temps, comme `delete_contact` : sans `confirm`, l'aperçu (titre,
 * début du contenu, pièces jointes) ; avec `confirm=true`, la suppression
 * définitive, pièces jointes du bucket comprises.
 */
export async function deleteNote(args: z.infer<typeof deleteNoteSchema>, ctx: UserContext) {
  const row = await requireNoteAuthorOrAdmin(args.id, ctx);
  const conn = db();
  const [att] = await conn
    .select({ n: count() })
    .from(noteAttachments)
    .where(eq(noteAttachments.noteId, row.id));
  const attachments = Number(att?.n ?? 0);
  const preview = {
    id: row.id,
    title: row.title,
    excerpt: row.content.slice(0, 160),
    subjectType: row.subjectType,
    subjectId: row.subjectId,
    attachments,
  };

  if (!args.confirm) return { preview: true as const, ...preview };

  await removeNoteAttachmentObjects([row.id]);
  await conn.delete(notes).where(eq(notes.id, row.id));
  return { deleted: true as const, ...preview };
}
