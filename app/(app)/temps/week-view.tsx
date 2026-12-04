"use client";

import { Desktop, Plus, Sparkle, Terminal } from "@phosphor-icons/react";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { moveTimeEntry } from "@/lib/actions/time-entries";
import { addDays, DAY_LABELS, startOfIsoWeek } from "@/lib/calendar";
import { formatDuration } from "@/lib/format";
import {
  type AttributionDialogEvent,
  CalendarEventAttributionDialog,
} from "./calendar-event-attribution-dialog";
import { DesktopDayActions } from "./desktop-day-actions";
import { TimeEntryDialog } from "./time-entry-dialog";

type EventTint = "blue" | "green" | "mauve" | "orange" | "red";

/**
 * Catégorie visuelle d'une entrée. Heuristique simple :
 *  - planned (créneau planifié) → mauve (réunion interne)
 *  - actual + projectId         → blue  (projet client)
 *  - actual + contactId only    → green (coworking — proxy : contact externe sans projet)
 *  - default                    → orange (admin / social)
 */
function entryTint(e: {
  kind: "planned" | "actual";
  projectId: string | null;
  contactId: string | null;
}): EventTint {
  if (e.kind === "planned") return "mauve";
  if (e.projectId) return "blue";
  if (e.contactId) return "green";
  return "orange";
}

const HOUR_HEIGHT = 48; // px par heure
const HOURS_START = 7; // 07:00
const HOURS_END = 24; // 24:00 (dernière étiquette affichée : 23:00)
const SNAP_MINUTES = 15;
const HOURS_COL_WIDTH = 60;
const HOURS_OF_DAY = Array.from({ length: HOURS_END - HOURS_START }, (_, i) => HOURS_START + i);
const CLICK_THRESHOLD_PX = 4;

type EntrySerialized = {
  id: string;
  kind: "planned" | "actual";
  startAt: string;
  endAt: string;
  title: string | null;
  description: string | null;
  taskId: string | null;
  projectId: string | null;
  contactId: string | null;
  color: string | null;
  /** Si non-null, ce time_entry mirror un event Google Calendar. */
  googleEventId: string | null;
};

export type GoogleEventSerialized = {
  /** db UUID du calendar_events row (utilisé par attributeCalendarEvent) */
  id: string;
  startAt: string;
  endAt: string;
  summary: string | null;
  location: string | null;
  htmlLink: string | null;
  calendarSummary: string | null;
  backgroundColor: string | null;
  /** Projet reconnu par la relève (cf. lib/time/calendar-attach.ts), à imputer d'un clic. */
  suggestion: { projectId: string; projectName: string } | null;
};

/**
 * Bloc d'activité Claude Code pas encore imputé (cf. getClaudeBlocksForUser).
 * Fantôme dans la grille : un clic ouvre le dialogue de créneau prérempli.
 */
export type ClaudeBlockSerialized = {
  id: string;
  segmentIds: string[];
  projectId: string | null;
  /** Projet, dépôt ou dossier — ce qu'on affiche sur le bloc. Null quand
   * la session n'a rien dit (ni git, ni dossier : anciennes versions du mod). */
  label: string | null;
  /** Titre proposé pour le créneau. */
  title: string;
  startAt: string;
  endAt: string;
  minutes: number;
};

/**
 * Bloc d'activité de l'app Mac pas encore validé (cf. lib/desktop/blocks.ts).
 * `suggested` : un projet est proposé ; `toSort` : rien de sûr, à trier.
 */
export type DesktopBlockSerialized = {
  id: string;
  segmentIds: string[];
  claudeSegmentIds: string[];
  status: "suggested" | "toSort";
  projectId: string | null;
  projectName: string | null;
  startAt: string;
  endAt: string;
  minutes: number;
  apps: { label: string; minutes: number }[];
  reasons: string[];
};

type Props = {
  weekStartIso: string;
  entries: EntrySerialized[];
  googleEvents: GoogleEventSerialized[];
  claudeBlocks: ClaudeBlockSerialized[];
  desktopBlocks: DesktopBlockSerialized[];
  /** Jours (YYYY-MM-DD, local) qui ont déjà des créneaux validés depuis l'app Mac. */
  desktopValidatedDays: string[];
  tasks: { id: string; title: string }[];
  projects: { id: string; name: string }[];
  contacts: { id: string; label: string }[];
};

type EntryDrag = {
  mode: "move" | "resize";
  id: string;
  originStart: Date;
  originEnd: Date;
  pointerStartY: number;
  pointerStartDayIndex: number;
  moved: boolean;
};

type CreateDrag = {
  dayIndex: number;
  day: Date;
  pointerStartY: number;
  /** minutes depuis HOURS_START au point d'origine, snappées. */
  originMinutes: number;
  /** minutes depuis HOURS_START au point courant, snappées. */
  currentMinutes: number;
};

export function WeekView({
  weekStartIso,
  entries,
  googleEvents,
  claudeBlocks,
  desktopBlocks,
  desktopValidatedDays,
  tasks,
  projects,
  contacts,
}: Props) {
  const weekStart = startOfIsoWeek(new Date(`${weekStartIso}T00:00:00`));
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));

  const [optimistic, setOptimistic] = useState(entries);

  // Resync l'état local quand le serveur renvoie de nouvelles entries
  // (création/mutation via dialog → router.refresh()). Sans ça, useState
  // garde sa valeur initiale et l'utilisateur ne voit rien jusqu'au reload.
  useEffect(() => {
    setOptimistic(entries);
  }, [entries]);
  const [entryDrag, setEntryDrag] = useState<EntryDrag | null>(null);
  const [createDrag, setCreateDrag] = useState<CreateDrag | null>(null);
  const [, startTransition] = useTransition();
  const gridRef = useRef<HTMLDivElement | null>(null);

  const [dialogState, setDialogState] = useState<
    | {
        mode: "create";
        defaults: { startAt: string; endAt: string };
        /** Création depuis un bloc Claude Code : préremplissage + imputation. */
        claude?: ClaudeBlockSerialized;
        /** Création depuis un bloc de l'app Mac. */
        desktop?: DesktopBlockSerialized;
      }
    | { mode: "edit"; entry: EntrySerialized }
    | null
  >(null);
  const [attributionEvent, setAttributionEvent] = useState<AttributionDialogEvent | null>(null);

  function onEntryClick(entry: EntrySerialized) {
    setDialogState({ mode: "edit", entry });
  }

  function startEntryDrag(
    e: React.PointerEvent<HTMLElement>,
    entry: EntrySerialized,
    mode: "move" | "resize",
  ) {
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);

    const start = new Date(entry.startAt);
    const end = new Date(entry.endAt);
    const dayIndex = (start.getDay() + 6) % 7;
    setEntryDrag({
      mode,
      id: entry.id,
      originStart: start,
      originEnd: end,
      pointerStartY: e.clientY,
      pointerStartDayIndex: dayIndex,
      moved: false,
    });
  }

  function startCreateDrag(e: React.PointerEvent<HTMLDivElement>, day: Date, dayIndex: number) {
    // Le pointer down sur une entrée existante a déjà fait stopPropagation.
    // Ici on n'attrape donc que les zones libres.
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);

    const minutes = snap(yToMinutes(e.clientY, e.currentTarget));
    setCreateDrag({
      dayIndex,
      day,
      pointerStartY: e.clientY,
      originMinutes: minutes,
      currentMinutes: minutes,
    });
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (entryDrag) {
      handleEntryDragMove(e);
      return;
    }
    if (createDrag && gridRef.current) {
      const col = getDayColumn(gridRef.current, createDrag.dayIndex);
      if (!col) return;
      const minutes = clamp(snap(yToMinutes(e.clientY, col)), 0, (HOURS_END - HOURS_START) * 60);
      if (minutes !== createDrag.currentMinutes) {
        setCreateDrag({ ...createDrag, currentMinutes: minutes });
      }
    }
  }

  function handleEntryDragMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!entryDrag || !gridRef.current) return;
    const deltaY = e.clientY - entryDrag.pointerStartY;
    const rawMinutes = (deltaY / HOUR_HEIGHT) * 60;
    const snappedMinutes = Math.round(rawMinutes / SNAP_MINUTES) * SNAP_MINUTES;

    if (entryDrag.mode === "resize") {
      const newEnd = new Date(entryDrag.originEnd.getTime() + snappedMinutes * 60_000);
      if (newEnd.getTime() - entryDrag.originStart.getTime() < SNAP_MINUTES * 60_000) return;
      setOptimistic((prev) =>
        prev.map((it) => (it.id === entryDrag.id ? { ...it, endAt: newEnd.toISOString() } : it)),
      );
      if (snappedMinutes !== 0 && !entryDrag.moved) setEntryDrag({ ...entryDrag, moved: true });
      return;
    }

    const targetDayIndex = computeDayIndex(e.clientX, gridRef.current);
    const newDayIndex = targetDayIndex ?? entryDrag.pointerStartDayIndex;
    const dayDelta = newDayIndex - entryDrag.pointerStartDayIndex;

    const newStart = shiftDate(entryDrag.originStart, dayDelta, snappedMinutes);
    const duration = entryDrag.originEnd.getTime() - entryDrag.originStart.getTime();
    const newEnd = new Date(newStart.getTime() + duration);

    setOptimistic((prev) =>
      prev.map((it) =>
        it.id === entryDrag.id
          ? { ...it, startAt: newStart.toISOString(), endAt: newEnd.toISOString() }
          : it,
      ),
    );
    if ((dayDelta !== 0 || snappedMinutes !== 0) && !entryDrag.moved) {
      setEntryDrag({ ...entryDrag, moved: true });
    }
  }

  function onPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (entryDrag) {
      finalizeEntryDrag();
      return;
    }
    if (createDrag) {
      finalizeCreateDrag(e);
    }
  }

  function finalizeEntryDrag() {
    if (!entryDrag) return;
    const { id, moved, originStart, originEnd } = entryDrag;
    setEntryDrag(null);
    if (!moved) return;

    const current = optimistic.find((it) => it.id === id);
    if (!current) return;

    startTransition(async () => {
      const result = await moveTimeEntry({
        id,
        startAt: current.startAt,
        endAt: current.endAt,
      });
      if (!result.ok) {
        toast.error(result.message);
        setOptimistic((prev) =>
          prev.map((it) =>
            it.id === id
              ? { ...it, startAt: originStart.toISOString(), endAt: originEnd.toISOString() }
              : it,
          ),
        );
      }
    });
  }

  function finalizeCreateDrag(e: React.PointerEvent<HTMLDivElement>) {
    if (!createDrag) return;
    const { day, originMinutes, currentMinutes, pointerStartY } = createDrag;
    setCreateDrag(null);

    const moved = Math.abs(e.clientY - pointerStartY) > CLICK_THRESHOLD_PX;

    let startMinutes: number;
    let endMinutes: number;

    if (!moved) {
      // Click simple → créneau d'1h aligné sur l'heure cliquée.
      const baseHour = Math.floor(originMinutes / 60);
      startMinutes = baseHour * 60;
      endMinutes = startMinutes + 60;
    } else {
      startMinutes = Math.min(originMinutes, currentMinutes);
      endMinutes = Math.max(originMinutes, currentMinutes);
      // Min 15 min.
      if (endMinutes - startMinutes < SNAP_MINUTES) endMinutes = startMinutes + SNAP_MINUTES;
    }

    const start = new Date(day);
    start.setHours(HOURS_START, 0, 0, 0);
    start.setMinutes(start.getMinutes() + startMinutes);

    const end = new Date(day);
    end.setHours(HOURS_START, 0, 0, 0);
    end.setMinutes(end.getMinutes() + endMinutes);

    setDialogState({
      mode: "create",
      defaults: { startAt: localInput(start), endAt: localInput(end) },
    });
  }

  return (
    <>
      <div className="overflow-x-auto rounded-xl border bg-card">
        <div
          ref={gridRef}
          className="grid select-none"
          style={{ gridTemplateColumns: `${HOURS_COL_WIDTH}px repeat(7, minmax(140px, 1fr))` }}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => {
            setEntryDrag(null);
            setCreateDrag(null);
          }}
        >
          <div className="border-r border-b bg-(--ds-bg-surface)" />
          {days.map((d, i) => {
            const today = isSameDay(d, new Date());
            const minutes = dayActualMinutes(d, optimistic);
            const claudeMinutes = dayClaudeMinutes(d, claudeBlocks);
            const desktop = dayDesktopMinutes(d, desktopBlocks);
            return (
              <div
                key={d.toISOString()}
                className="space-y-0.5 border-r border-b px-3 py-2.5 text-xs"
                style={{
                  background: today ? "var(--ds-primary-50)" : "var(--ds-bg-surface)",
                }}
              >
                <p
                  className="font-semibold text-[13px]"
                  style={{ color: today ? "var(--ds-primary-900)" : "var(--ds-text)" }}
                >
                  {DAY_LABELS[i]}
                </p>
                <p className="text-(--ds-text-tertiary) text-[12px]">
                  {d.getDate()}/{String(d.getMonth() + 1).padStart(2, "0")}
                </p>
                <p
                  className="font-semibold text-[12px] tabular-nums"
                  style={{
                    color: minutes > 0 ? "var(--ds-tint-green-text)" : "var(--ds-text-tertiary)",
                  }}
                  title="Temps réalisé sur la journée"
                >
                  {minutes > 0 ? formatDuration(minutes) : "—"}
                </p>
                {claudeMinutes > 0 ? (
                  <p
                    className="inline-flex items-center gap-1 text-[11px] tabular-nums"
                    style={{ color: "var(--ds-tint-mauve-text)" }}
                    title="Activité Claude Code à imputer"
                  >
                    <Terminal size={11} weight="duotone" />
                    {formatDuration(claudeMinutes)} à imputer
                  </p>
                ) : null}
                <DesktopDayActions
                  date={isoLocalDay(d)}
                  suggestedMinutes={desktop.suggested}
                  toSortMinutes={desktop.toSort}
                  validated={desktopValidatedDays.includes(isoLocalDay(d))}
                  future={d.getTime() > Date.now()}
                />
              </div>
            );
          })}

          {/* Colonne heures */}
          <div
            className="border-r bg-muted/30"
            style={{ height: HOUR_HEIGHT * (HOURS_END - HOURS_START) }}
          >
            {HOURS_OF_DAY.map((hour) => (
              <div
                key={hour}
                className="border-b pr-1 text-right text-[10px] text-muted-foreground"
                style={{ height: HOUR_HEIGHT }}
              >
                {String(hour).padStart(2, "0")}:00
              </div>
            ))}
          </div>

          {days.map((day, dayIndex) => (
            <DayColumn
              key={day.toISOString()}
              day={day}
              dayIndex={dayIndex}
              entries={optimistic}
              googleEvents={googleEvents}
              claudeBlocks={claudeBlocks}
              desktopBlocks={desktopBlocks}
              entryDragId={entryDrag?.id ?? null}
              createDrag={createDrag?.dayIndex === dayIndex ? createDrag : null}
              onEntryClick={onEntryClick}
              onGoogleEventClick={(g) =>
                setAttributionEvent({
                  calendarEventId: g.id,
                  summary: g.summary,
                  startAt: g.startAt,
                  endAt: g.endAt,
                  location: g.location,
                  htmlLink: g.htmlLink,
                  suggestion: g.suggestion,
                })
              }
              onClaudeBlockClick={(b) =>
                setDialogState({
                  mode: "create",
                  defaults: {
                    startAt: localInput(new Date(b.startAt)),
                    endAt: localInput(new Date(b.endAt)),
                  },
                  claude: b,
                })
              }
              onDesktopBlockClick={(b) =>
                setDialogState({
                  mode: "create",
                  defaults: {
                    startAt: localInput(new Date(b.startAt)),
                    endAt: localInput(new Date(b.endAt)),
                  },
                  desktop: b,
                })
              }
              startEntryDrag={startEntryDrag}
              startCreateDrag={startCreateDrag}
            />
          ))}
        </div>
      </div>

      <CategoryLegend />

      <Button
        onClick={() => setDialogState({ mode: "create", defaults: defaultRange() })}
        className="gap-1.5"
      >
        <Plus size={13} weight="bold" />
        Nouveau créneau
      </Button>

      {attributionEvent ? (
        <CalendarEventAttributionDialog
          event={attributionEvent}
          projects={projects}
          onClose={() => setAttributionEvent(null)}
        />
      ) : null}

      {dialogState ? (
        <TimeEntryDialog
          open
          onClose={() => setDialogState(null)}
          mode={dialogState.mode}
          tasks={tasks}
          projects={projects}
          contacts={contacts}
          defaults={
            dialogState.mode === "create"
              ? {
                  kind: "actual",
                  startAt: dialogState.defaults.startAt,
                  endAt: dialogState.defaults.endAt,
                  title: dialogState.desktop?.projectName ?? dialogState.claude?.title ?? "",
                  description: "",
                  taskId: "",
                  projectId: dialogState.desktop?.projectId ?? dialogState.claude?.projectId ?? "",
                  contactId: "",
                  claudeSegmentIds:
                    dialogState.desktop?.claudeSegmentIds ?? dialogState.claude?.segmentIds,
                  claudeLabel: dialogState.claude?.label,
                  desktopSegmentIds: dialogState.desktop?.segmentIds,
                  desktopSummary: dialogState.desktop ? appsSummary(dialogState.desktop) : null,
                }
              : {
                  id: dialogState.entry.id,
                  kind: dialogState.entry.kind,
                  startAt: localInput(new Date(dialogState.entry.startAt)),
                  endAt: localInput(new Date(dialogState.entry.endAt)),
                  title: dialogState.entry.title ?? "",
                  description: dialogState.entry.description ?? "",
                  taskId: dialogState.entry.taskId ?? "",
                  projectId: dialogState.entry.projectId ?? "",
                  contactId: dialogState.entry.contactId ?? "",
                }
          }
        />
      ) : null}
    </>
  );
}

function DayColumn({
  day,
  dayIndex,
  entries,
  googleEvents,
  claudeBlocks,
  desktopBlocks,
  entryDragId,
  createDrag,
  onEntryClick,
  onGoogleEventClick,
  onClaudeBlockClick,
  onDesktopBlockClick,
  startEntryDrag,
  startCreateDrag,
}: {
  day: Date;
  dayIndex: number;
  entries: EntrySerialized[];
  googleEvents: GoogleEventSerialized[];
  claudeBlocks: ClaudeBlockSerialized[];
  desktopBlocks: DesktopBlockSerialized[];
  entryDragId: string | null;
  createDrag: CreateDrag | null;
  onEntryClick: (entry: EntrySerialized) => void;
  onGoogleEventClick: (event: GoogleEventSerialized) => void;
  onClaudeBlockClick: (block: ClaudeBlockSerialized) => void;
  onDesktopBlockClick: (block: DesktopBlockSerialized) => void;
  startEntryDrag: (
    e: React.PointerEvent<HTMLElement>,
    entry: EntrySerialized,
    mode: "move" | "resize",
  ) => void;
  startCreateDrag: (e: React.PointerEvent<HTMLDivElement>, day: Date, dayIndex: number) => void;
}) {
  const dayEntries = entries.filter((e) => isSameDay(new Date(e.startAt), day));
  const dayGoogleEvents = googleEvents.filter((e) => isSameDay(new Date(e.startAt), day));
  const dayClaudeBlocks = claudeBlocks.filter((b) => isSameDay(new Date(b.startAt), day));
  const dayDesktopBlocks = desktopBlocks.filter(
    (b) => isSameDay(new Date(b.startAt), day) && b.minutes >= MIN_DESKTOP_BLOCK_MINUTES,
  );
  const now = new Date();
  const isToday = isSameDay(day, now);
  const nowMinutes = (now.getHours() - HOURS_START) * 60 + now.getMinutes();
  const showNowLine = isToday && nowMinutes >= 0 && nowMinutes <= (HOURS_END - HOURS_START) * 60;
  const nowTop = (nowMinutes / 60) * HOUR_HEIGHT;

  return (
    <div
      className="relative border-r"
      style={{
        height: HOUR_HEIGHT * (HOURS_END - HOURS_START),
        background: isToday ? "var(--ds-primary-50)" : undefined,
      }}
      onPointerDown={(e) => {
        // Filtre les boutons gauche uniquement.
        if (e.button !== 0) return;
        startCreateDrag(e, day, dayIndex);
      }}
    >
      {HOURS_OF_DAY.map((hour, idx) => (
        <div
          key={hour}
          className="absolute right-0 left-0 border-b"
          style={{ top: idx * HOUR_HEIGHT, height: HOUR_HEIGHT, pointerEvents: "none" }}
        />
      ))}

      {showNowLine ? (
        <div
          className="pointer-events-none absolute right-0 left-0 z-5"
          style={{ top: nowTop, borderTop: "2px solid var(--ds-tint-red-dot)" }}
        >
          <span
            className="absolute left-0 inline-block size-2 -translate-y-1/2 rounded-full"
            style={{ background: "var(--ds-tint-red-dot)" }}
          />
        </div>
      ) : null}

      {/* Ghost de création */}
      {createDrag ? (
        <div
          className="pointer-events-none absolute right-1 left-1 rounded border-2 border-primary/60 border-dashed bg-primary/15"
          style={{
            top: (Math.min(createDrag.originMinutes, createDrag.currentMinutes) / 60) * HOUR_HEIGHT,
            height:
              Math.max(
                SNAP_MINUTES / 60,
                Math.abs(createDrag.currentMinutes - createDrag.originMinutes) / 60,
              ) * HOUR_HEIGHT,
          }}
        >
          <p className="px-1.5 py-1 font-medium text-[10px] text-primary">
            {formatMinutesAfter(day, Math.min(createDrag.originMinutes, createDrag.currentMinutes))}
            {" – "}
            {formatMinutesAfter(day, Math.max(createDrag.originMinutes, createDrag.currentMinutes))}
          </p>
        </div>
      ) : null}

      {(() => {
        // Layout combiné : time_entries + events Google partagent les
        // lanes pour s'empiler horizontalement quand ils se chevauchent
        // (au lieu d'être superposés en z-stack).
        const layoutItems = [
          ...dayEntries.map((e) => ({ id: e.id, startAt: e.startAt, endAt: e.endAt })),
          ...dayGoogleEvents.map((g) => ({ id: g.id, startAt: g.startAt, endAt: g.endAt })),
          ...dayClaudeBlocks.map((b) => ({ id: b.id, startAt: b.startAt, endAt: b.endAt })),
          ...dayDesktopBlocks.map((b) => ({ id: b.id, startAt: b.startAt, endAt: b.endAt })),
        ];
        const layout = layoutDayEntries(layoutItems);
        const gutter = 2;

        return (
          <>
            {/* Activité de l'app Mac — proposée (bleu) ou à trier (orange), clic = créneau */}
            {dayDesktopBlocks.map((b) => {
              const start = new Date(b.startAt);
              const end = new Date(b.endAt);
              const startMinutes = (start.getHours() - HOURS_START) * 60 + start.getMinutes();
              const durationMinutes = Math.max(
                15,
                Math.round((end.getTime() - start.getTime()) / 60_000),
              );
              const visibleStart = Math.max(0, startMinutes);
              const visibleEnd = Math.min(
                (HOURS_END - HOURS_START) * 60,
                startMinutes + durationMinutes,
              );
              if (visibleEnd <= visibleStart) return null;
              const top = (visibleStart / 60) * HOUR_HEIGHT;
              const height = ((visibleEnd - visibleStart) / 60) * HOUR_HEIGHT - 2;
              const slot = layout.get(b.id) ?? { lane: 0, lanes: 1 };
              const widthPct = 100 / slot.lanes;
              const leftPct = slot.lane * widthPct;
              const tint = b.status === "suggested" ? "blue" : "orange";
              const label = b.status === "suggested" ? (b.projectName ?? "Projet") : "À trier";
              return (
                <button
                  type="button"
                  key={b.id}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onDesktopBlockClick(b);
                  }}
                  className="absolute z-1 cursor-pointer overflow-hidden rounded-md border border-dashed px-1.5 py-1 text-left text-[10px] leading-tight transition-colors hover:border-solid"
                  style={{
                    top,
                    height,
                    left: `calc(${leftPct}% + 2px)`,
                    width: `calc(${widthPct}% - ${gutter + 2}px)`,
                    borderColor: `var(--ds-tint-${tint}-dot)`,
                    color: `var(--ds-tint-${tint}-text)`,
                    background: `var(--ds-tint-${tint}-bg)`,
                  }}
                  title={`${label} · ${formatDuration(b.minutes)} — ${appsSummary(b)}${
                    b.reasons.length > 0 ? ` (${b.reasons.join(", ")})` : ""
                  } — clic pour imputer`}
                >
                  <p className="flex items-center gap-1 truncate font-medium text-[11px]">
                    <Desktop size={11} weight="duotone" className="shrink-0" />
                    <span className="truncate">{label}</span>
                  </p>
                  <p className="truncate text-[9px] tabular-nums opacity-80">
                    {formatHm(start)}–{formatHm(end)} ·{" "}
                    {b.status === "suggested" ? "proposé" : (b.apps[0]?.label ?? "à trier")}
                  </p>
                </button>
              );
            })}
            {/* Activité Claude Code à imputer — fantôme hachuré, clic = créneau */}
            {dayClaudeBlocks.map((b) => {
              const start = new Date(b.startAt);
              const end = new Date(b.endAt);
              const startMinutes = (start.getHours() - HOURS_START) * 60 + start.getMinutes();
              const durationMinutes = Math.max(
                15,
                Math.round((end.getTime() - start.getTime()) / 60_000),
              );
              const visibleStart = Math.max(0, startMinutes);
              const visibleEnd = Math.min(
                (HOURS_END - HOURS_START) * 60,
                startMinutes + durationMinutes,
              );
              if (visibleEnd <= visibleStart) return null;
              const top = (visibleStart / 60) * HOUR_HEIGHT;
              const height = ((visibleEnd - visibleStart) / 60) * HOUR_HEIGHT - 2;
              const slot = layout.get(b.id) ?? { lane: 0, lanes: 1 };
              const widthPct = 100 / slot.lanes;
              const leftPct = slot.lane * widthPct;
              return (
                <button
                  type="button"
                  key={b.id}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onClaudeBlockClick(b);
                  }}
                  className="absolute z-1 cursor-pointer overflow-hidden rounded-md border border-dashed px-1.5 py-1 text-left text-[10px] leading-tight transition-colors hover:border-solid"
                  style={{
                    top,
                    height,
                    left: `calc(${leftPct}% + 2px)`,
                    width: `calc(${widthPct}% - ${gutter + 2}px)`,
                    borderColor: "var(--ds-tint-mauve-dot)",
                    color: "var(--ds-tint-mauve-text)",
                    backgroundImage:
                      "repeating-linear-gradient(135deg, var(--ds-tint-mauve-bg) 0 6px, transparent 6px 12px)",
                  }}
                  title={`${b.label ?? "Séance"} · ${formatDuration(b.minutes)} dans Claude Code — clic pour imputer`}
                >
                  <p className="flex items-center gap-1 truncate font-medium text-[11px]">
                    <Terminal size={11} weight="duotone" className="shrink-0" />
                    <span className="truncate">{b.label ?? "Claude Code"}</span>
                  </p>
                  <p className="text-[9px] tabular-nums opacity-80">
                    {formatHm(start)}–{formatHm(end)} · à imputer
                  </p>
                </button>
              );
            })}
            {/* Events Google Calendar — lecture seule, partagent les lanes */}
            {dayGoogleEvents.map((g) => {
              const start = new Date(g.startAt);
              const end = new Date(g.endAt);
              const startMinutes = (start.getHours() - HOURS_START) * 60 + start.getMinutes();
              const durationMinutes = Math.max(
                15,
                Math.round((end.getTime() - start.getTime()) / 60_000),
              );
              const visibleStart = Math.max(0, startMinutes);
              const visibleEnd = Math.min(
                (HOURS_END - HOURS_START) * 60,
                startMinutes + durationMinutes,
              );
              if (visibleEnd <= visibleStart) return null;
              const top = (visibleStart / 60) * HOUR_HEIGHT;
              const height = ((visibleEnd - visibleStart) / 60) * HOUR_HEIGHT - 2;
              const bg = g.backgroundColor ?? "#94a3b8";
              const slot = layout.get(g.id) ?? { lane: 0, lanes: 1 };
              const widthPct = 100 / slot.lanes;
              const leftPct = slot.lane * widthPct;
              return (
                <button
                  type="button"
                  key={g.id}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onGoogleEventClick(g);
                  }}
                  className={`absolute z-1 cursor-pointer overflow-hidden rounded border-l-4 px-1.5 py-1 text-left text-[10px] leading-tight transition-opacity hover:opacity-100 ${g.suggestion ? "border border-l-4 border-dashed opacity-95" : "opacity-80"}`}
                  style={{
                    top,
                    height,
                    backgroundColor: g.suggestion ? "var(--ds-tint-blue-bg)" : `${bg}20`,
                    borderLeftColor: g.suggestion ? "var(--ds-tint-blue-dot)" : bg,
                    borderColor: g.suggestion ? "var(--ds-tint-blue-dot)" : undefined,
                    left: `calc(${leftPct}% + 2px)`,
                    width: `calc(${widthPct}% - ${gutter + 2}px)`,
                  }}
                  title={
                    g.suggestion
                      ? `${g.summary ?? "Sans titre"} — reconnu : ${g.suggestion.projectName}, clic pour imputer`
                      : `${g.summary ?? "Sans titre"} — clic pour attribuer à un projet`
                  }
                >
                  <p className="truncate font-medium text-foreground/80">
                    {g.summary ?? "Sans titre"}
                  </p>
                  {g.suggestion ? (
                    <p
                      className="flex items-center gap-1 truncate text-[9px]"
                      style={{ color: "var(--ds-tint-blue-text)" }}
                    >
                      <Sparkle size={10} weight="duotone" className="shrink-0" />
                      <span className="truncate">{g.suggestion.projectName}</span>
                    </p>
                  ) : null}
                  <p className="text-[9px] text-muted-foreground">
                    {formatHm(start)}–{formatHm(end)}
                    {g.location ? ` · ${g.location}` : ""}
                  </p>
                </button>
              );
            })}

            {dayEntries.map((e) => {
              const start = new Date(e.startAt);
              const end = new Date(e.endAt);
              const startMinutes = (start.getHours() - HOURS_START) * 60 + start.getMinutes();
              const durationMinutes = Math.max(
                15,
                Math.round((end.getTime() - start.getTime()) / 60_000),
              );
              const top = (startMinutes / 60) * HOUR_HEIGHT;
              const height = (durationMinutes / 60) * HOUR_HEIGHT - 2;
              const tint = entryTint(e);
              const isDragging = entryDragId === e.id;

              const slot = layout.get(e.id) ?? { lane: 0, lanes: 1 };
              const widthPct = 100 / slot.lanes;
              const leftPct = slot.lane * widthPct;

              const inlineBg = e.color ?? `var(--ds-tint-${tint}-bg)`;
              const accent = e.color ?? `var(--ds-tint-${tint}-dot)`;
              const text = `var(--ds-tint-${tint}-text)`;

              return (
                <div
                  key={e.id}
                  className={`absolute z-1 overflow-hidden rounded-md text-left text-[11px] leading-tight shadow-[0_1px_2px_rgba(15,15,15,0.04)] ${
                    isDragging ? "z-10 opacity-90 shadow-lg ring-2 ring-primary/50" : ""
                  }`}
                  style={{
                    top,
                    height,
                    background: inlineBg,
                    borderLeft: `3px solid ${accent}`,
                    color: text,
                    left: `calc(${leftPct}% + 2px)`,
                    width: `calc(${widthPct}% - ${gutter + 2}px)`,
                  }}
                >
                  <button
                    type="button"
                    className="block h-full w-full cursor-grab overflow-hidden px-2 py-1 text-left active:cursor-grabbing"
                    onPointerDown={(ev) => startEntryDrag(ev, e, "move")}
                    onClick={(ev) => {
                      if (isDragging) {
                        ev.preventDefault();
                        return;
                      }
                      onEntryClick(e);
                    }}
                  >
                    <p className="flex items-center gap-1 truncate font-medium text-[12px] leading-tight">
                      {e.googleEventId ? (
                        <span
                          className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-sm bg-foreground/10 font-semibold text-[8px] text-foreground/70"
                          title="Importé depuis Google Calendar"
                        >
                          G
                        </span>
                      ) : null}
                      <span className="truncate">{e.title ?? "Sans titre"}</span>
                    </p>
                    <p className="mt-px text-[10px] tabular-nums opacity-70">
                      {formatHm(start)}–{formatHm(end)}
                    </p>
                  </button>
                  {/* Poignée de redimensionnement : un bouton, comme le bloc
                      « move » juste au-dessus — focusable nativement, sans
                      rôle ARIA à bricoler. */}
                  <button
                    type="button"
                    className="absolute right-0 bottom-0 left-0 h-2 cursor-ns-resize bg-foreground/0 hover:bg-foreground/10"
                    onPointerDown={(ev) => startEntryDrag(ev, e, "resize")}
                    aria-label="Redimensionner"
                  />
                </div>
              );
            })}
          </>
        );
      })()}
    </div>
  );
}

function CategoryLegend() {
  const items: { tint: EventTint; label: string }[] = [
    { tint: "blue", label: "Projet client" },
    { tint: "green", label: "Coworking" },
    { tint: "mauve", label: "Planifié / réunion" },
    { tint: "orange", label: "Social / admin" },
    { tint: "red", label: "Important" },
  ];
  return (
    <div className="flex flex-wrap items-center gap-4 text-[12px] text-muted-foreground">
      <span className="text-(--ds-text-tertiary)">Catégories</span>
      {items.map((it) => (
        <span key={it.tint} className="inline-flex items-center gap-1.5">
          <span
            className="inline-block size-2.5 rounded-[3px]"
            style={{ background: `var(--ds-tint-${it.tint}-dot)` }}
          />
          {it.label}
        </span>
      ))}
      <span className="inline-flex items-center gap-1.5">
        <span
          className="inline-block size-2.5 rounded-[3px] border border-dashed"
          style={{
            borderColor: "var(--ds-tint-mauve-dot)",
            backgroundImage:
              "repeating-linear-gradient(135deg, var(--ds-tint-mauve-bg) 0 2px, transparent 2px 4px)",
          }}
        />
        Claude Code à imputer
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span
          className="inline-block size-2.5 rounded-[3px] border border-dashed"
          style={{
            borderColor: "var(--ds-tint-blue-dot)",
            background: "var(--ds-tint-blue-bg)",
          }}
        />
        App Mac : proposé
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span
          className="inline-block size-2.5 rounded-[3px] border border-dashed"
          style={{
            borderColor: "var(--ds-tint-orange-dot)",
            background: "var(--ds-tint-orange-bg)",
          }}
        />
        App Mac : à trier
      </span>
    </div>
  );
}

/**
 * Calcule, pour chaque entrée du jour, sa "lane" (colonne) et le nombre
 * total de lanes dans son cluster d'overlap. Les entrées qui se chevauchent
 * sont placées côte à côte ; les autres prennent toute la largeur.
 *
 * Algo classique :
 *  1. Tri par startAt croissant (puis durée décroissante en cas d'égalité).
 *  2. On maintient un tableau `columnsEnd` (fin de la dernière entrée
 *     placée dans chaque lane). On range chaque entrée dans la première
 *     lane libre (où `end <= start` de l'entrée courante).
 *  3. Quand toutes les lanes courantes se terminent avant la prochaine
 *     entrée, on "flush" le cluster : toutes les entrées du cluster
 *     reçoivent comme `lanes` la taille max atteinte par `columnsEnd`.
 */
function layoutDayEntries(
  entries: { id: string; startAt: string; endAt: string }[],
): Map<string, { lane: number; lanes: number }> {
  const out = new Map<string, { lane: number; lanes: number }>();
  if (entries.length === 0) return out;

  const sorted = [...entries].sort((a, b) => {
    const aStart = new Date(a.startAt).getTime();
    const bStart = new Date(b.startAt).getTime();
    if (aStart !== bStart) return aStart - bStart;
    return new Date(b.endAt).getTime() - new Date(a.endAt).getTime();
  });

  let cluster: string[] = [];
  let columnsEnd: number[] = [];

  const flush = () => {
    const lanes = Math.max(1, columnsEnd.length);
    for (const id of cluster) {
      const prev = out.get(id);
      if (prev) out.set(id, { ...prev, lanes });
    }
    cluster = [];
    columnsEnd = [];
  };

  for (const e of sorted) {
    const start = new Date(e.startAt).getTime();
    const end = new Date(e.endAt).getTime();

    if (cluster.length > 0 && columnsEnd.every((t) => t <= start)) flush();

    let lane = columnsEnd.findIndex((t) => t <= start);
    if (lane === -1) {
      lane = columnsEnd.length;
      columnsEnd.push(end);
    } else {
      columnsEnd[lane] = end;
    }
    out.set(e.id, { lane, lanes: 0 });
    cluster.push(e.id);
  }
  flush();
  return out;
}

// ---------- helpers ----------

function dayActualMinutes(day: Date, entries: EntrySerialized[]): number {
  return entries
    .filter((e) => e.kind === "actual" && isSameDay(new Date(e.startAt), day))
    .reduce((acc, e) => {
      const start = new Date(e.startAt).getTime();
      const end = new Date(e.endAt).getTime();
      return acc + Math.max(0, (end - start) / 60000);
    }, 0);
}

/** Signal Claude Code non tranché sur la journée (minutes brutes des blocs). */
function dayClaudeMinutes(day: Date, blocks: ClaudeBlockSerialized[]): number {
  return blocks
    .filter((b) => isSameDay(new Date(b.startAt), day))
    .reduce((acc, b) => acc + b.minutes, 0);
}

/** Sous ce seuil, un bloc isolé reste dans l'onglet Tri, pas dans la grille. */
const MIN_DESKTOP_BLOCK_MINUTES = 2;

/** Activité de l'app Mac non validée sur la journée, par état. */
function dayDesktopMinutes(
  day: Date,
  blocks: DesktopBlockSerialized[],
): { suggested: number; toSort: number } {
  const out = { suggested: 0, toSort: 0 };
  for (const b of blocks) {
    if (!isSameDay(new Date(b.startAt), day)) continue;
    if (b.status === "suggested") out.suggested += b.minutes;
    else out.toSort += b.minutes;
  }
  return out;
}

function appsSummary(b: DesktopBlockSerialized): string {
  return b.apps.map((a) => `${a.label} ${formatDuration(a.minutes)}`).join(", ");
}

function isoLocalDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function localInput(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const h = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${day}T${h}:${min}`;
}

function formatHm(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function formatMinutesAfter(day: Date, minutesFromHoursStart: number): string {
  const d = new Date(day);
  d.setHours(HOURS_START, 0, 0, 0);
  d.setMinutes(d.getMinutes() + minutesFromHoursStart);
  return formatHm(d);
}

function defaultRange() {
  const now = new Date();
  now.setMinutes(0, 0, 0);
  const end = new Date(now);
  end.setHours(end.getHours() + 1);
  return { startAt: localInput(now), endAt: localInput(end) };
}

function shiftDate(d: Date, dayDelta: number, minutesDelta: number): Date {
  const result = new Date(d);
  result.setDate(result.getDate() + dayDelta);
  result.setMinutes(result.getMinutes() + minutesDelta);
  return result;
}

function computeDayIndex(clientX: number, grid: HTMLElement): number | null {
  const rect = grid.getBoundingClientRect();
  const offsetX = clientX - rect.left;
  const dayCol = (rect.width - HOURS_COL_WIDTH) / 7;
  if (offsetX < HOURS_COL_WIDTH) return 0;
  const idx = Math.floor((offsetX - HOURS_COL_WIDTH) / dayCol);
  if (idx < 0 || idx > 6) return null;
  return idx;
}

function yToMinutes(clientY: number, columnElement: HTMLElement): number {
  const rect = columnElement.getBoundingClientRect();
  const offsetY = clientY - rect.top;
  return (offsetY / HOUR_HEIGHT) * 60;
}

function snap(minutes: number): number {
  return Math.round(minutes / SNAP_MINUTES) * SNAP_MINUTES;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Récupère l'élément DOM d'une colonne jour (1-7) dans la grille (col 0 = heures).
 */
function getDayColumn(grid: HTMLElement, dayIndex: number): HTMLElement | null {
  // Children layout : header coin + 7 headers jours + col heures + 7 colonnes jours.
  // Col jour `dayIndex` est à l'index 1 + 7 + 1 + dayIndex = 9 + dayIndex.
  const child = grid.children[9 + dayIndex];
  return child instanceof HTMLElement ? child : null;
}
