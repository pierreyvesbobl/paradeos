"use client";

import { ArrowCounterClockwise, CheckCircle, Desktop } from "@phosphor-icons/react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import Link from "@/components/link";
import { reopenDesktopDay, validateDesktopDay } from "@/lib/actions/desktop-activity";
import { formatDuration } from "@/lib/format";

/**
 * En-tête de jour de la grille : ce que l'app Mac a capté et pas encore
 * validé, et le geste qui clôt la journée. « Valider » transforme les blocs
 * proposés en réalisé ; il est refusé tant qu'il reste à trier.
 */
export function DesktopDayActions({
  date,
  suggestedMinutes,
  toSortMinutes,
  validated,
  future,
}: {
  date: string;
  suggestedMinutes: number;
  toSortMinutes: number;
  validated: boolean;
  future: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  if (future || (suggestedMinutes === 0 && toSortMinutes === 0 && !validated)) return null;

  function validate() {
    startTransition(async () => {
      const res = await validateDesktopDay({ date });
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      toast.success(
        res.data.created > 0
          ? `Journée validée : ${formatDuration(res.data.minutes)} en ${res.data.created} créneau${res.data.created > 1 ? "x" : ""}.`
          : "Rien à valider.",
      );
      router.refresh();
    });
  }

  function reopen() {
    startTransition(async () => {
      const res = await reopenDesktopDay({ date });
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      toast.success("Journée rouverte : les blocs sont de nouveau à valider.");
      router.refresh();
    });
  }

  const pendingWork = suggestedMinutes > 0 || toSortMinutes > 0;

  return (
    <div className="space-y-0.5 pt-0.5">
      {pendingWork ? (
        <p
          className="inline-flex flex-wrap items-center gap-1 text-[11px] tabular-nums"
          style={{ color: "var(--ds-tint-blue-text)" }}
          title="Activité captée par l'app Mac, pas encore validée"
        >
          <Desktop size={11} weight="duotone" />
          {suggestedMinutes > 0 ? `${formatDuration(suggestedMinutes)} à valider` : null}
          {suggestedMinutes > 0 && toSortMinutes > 0 ? " · " : null}
          {toSortMinutes > 0 ? (
            <Link
              href={`/temps?tab=tri&day=${date}`}
              className="underline-offset-2 hover:underline"
              style={{ color: "var(--ds-tint-orange-text)" }}
            >
              {formatDuration(toSortMinutes)} à trier
            </Link>
          ) : null}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        {suggestedMinutes > 0 ? (
          <button
            type="button"
            onClick={validate}
            disabled={pending}
            className="inline-flex items-center gap-1 font-medium text-[11px] disabled:opacity-50"
            style={{ color: "var(--ds-tint-green-text)" }}
          >
            <CheckCircle size={12} weight="bold" />
            Valider la journée
          </button>
        ) : null}
        {validated ? (
          <button
            type="button"
            onClick={reopen}
            disabled={pending}
            className="inline-flex items-center gap-1 text-(--ds-text-tertiary) text-[11px] hover:text-foreground disabled:opacity-50"
            title="Supprime les créneaux validés depuis l'app Mac ce jour-là ; les blocs reviennent"
          >
            <ArrowCounterClockwise size={11} />
            Rouvrir
          </button>
        ) : null}
      </div>
    </div>
  );
}
