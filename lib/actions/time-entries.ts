"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { timeEntries } from "@/db/schema/time-entries";
import { action } from "@/lib/actions/action";
import { db } from "@/lib/db/server";
import { attachDesktopSegments, claimableDesktopSegments } from "@/lib/desktop/blocks";
import {
  createTimeEntrySchema,
  deleteTimeEntrySchema,
  moveTimeEntrySchema,
  updateTimeEntrySchema,
} from "@/lib/schemas/time-entries";
import { dismissCalendarLinkForTimeEntry } from "@/lib/time/calendar-attach";
import { attachClaudeSegments, claimableClaudeSegments } from "@/lib/time/claude-blocks";

export const createTimeEntry = action(createTimeEntrySchema, async ({ input, user }) => {
  const conn = await db();

  // Imputation d'un bloc Claude Code : on ne prend que les segments de
  // l'utilisateur encore libres. Un bloc déjà tranché (autre onglet, double
  // clic) ne doit pas produire un second créneau.
  const segmentIds = input.claudeSegmentIds ?? [];
  const segments = await claimableClaudeSegments(conn, user.id, segmentIds);
  const desktopIds = input.desktopSegmentIds ?? [];
  const desktop = await claimableDesktopSegments(conn, user.id, desktopIds);
  if (
    desktopIds.length > 0 ? desktop.length === 0 : segmentIds.length > 0 && segments.length === 0
  ) {
    throw new Error("Ce bloc d'activité a déjà été imputé.");
  }

  const [row] = await conn
    .insert(timeEntries)
    .values({
      userId: user.id,
      kind: input.kind,
      startAt: new Date(input.startAt),
      endAt: new Date(input.endAt),
      title: input.title ?? null,
      description: input.description ?? null,
      taskId: input.taskId ?? null,
      projectId: input.projectId ?? null,
      contactId: input.contactId ?? null,
      color: input.color ?? null,
      source: desktop.length > 0 ? "desktop" : segments.length > 0 ? "claude_code" : "manual",
      sourceRef: desktop[0]?.sourceRef ?? segments[0]?.sourceRef ?? null,
    })
    .returning({ id: timeEntries.id });

  if (row) {
    await attachClaudeSegments(
      conn,
      segments.map((s) => s.id),
      row.id,
    );
    await attachDesktopSegments(
      conn,
      desktop.map((s) => s.id),
      row.id,
    );
  }

  revalidatePath("/temps");
  revalidatePath("/");
  if (input.projectId) revalidatePath(`/projets/${input.projectId}`);
  return { id: row?.id };
});

export const updateTimeEntry = action(updateTimeEntrySchema, async ({ input, user }) => {
  const conn = await db();
  await conn
    .update(timeEntries)
    .set({
      kind: input.kind,
      startAt: new Date(input.startAt),
      endAt: new Date(input.endAt),
      title: input.title ?? null,
      description: input.description ?? null,
      taskId: input.taskId ?? null,
      projectId: input.projectId ?? null,
      contactId: input.contactId ?? null,
      color: input.color ?? null,
    })
    .where(and(eq(timeEntries.id, input.id), eq(timeEntries.userId, user.id)));

  revalidatePath("/temps");
  revalidatePath("/");
  if (input.projectId) revalidatePath(`/projets/${input.projectId}`);
  return { id: input.id };
});

/** Action légère : déplace ou redimensionne un créneau. */
export const moveTimeEntry = action(moveTimeEntrySchema, async ({ input, user }) => {
  const conn = await db();
  await conn
    .update(timeEntries)
    .set({
      startAt: new Date(input.startAt),
      endAt: new Date(input.endAt),
    })
    .where(and(eq(timeEntries.id, input.id), eq(timeEntries.userId, user.id)));
  revalidatePath("/temps");
  revalidatePath("/");
  return { id: input.id };
});

export const deleteTimeEntry = action(deleteTimeEntrySchema, async ({ input, user }) => {
  const conn = await db();
  // Miroir d'un rendez-vous : le supprimer vaut refus, la relève n'y revient pas.
  const [own] = await conn
    .select({ id: timeEntries.id })
    .from(timeEntries)
    .where(and(eq(timeEntries.id, input.id), eq(timeEntries.userId, user.id)))
    .limit(1);
  if (own) await dismissCalendarLinkForTimeEntry(conn, own.id);
  await conn
    .delete(timeEntries)
    .where(and(eq(timeEntries.id, input.id), eq(timeEntries.userId, user.id)));
  revalidatePath("/temps");
  revalidatePath("/");
  return { id: input.id };
});
