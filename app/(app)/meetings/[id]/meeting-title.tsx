"use client";

import { InlineText } from "@/components/inline/inline-text";
import { updateMeetingTitle } from "@/lib/actions/meetings";
import { DemoBlur } from "@/lib/demo/components";
import { useDemoMode } from "@/lib/demo/context";

/**
 * Titre de la réunion, modifiable au clic (Entrée valide, Échap annule).
 * Le titre arrive souvent brut de la source (nom du fichier Drive, objet
 * du mail) : on doit pouvoir le reformuler sans quitter la fiche.
 */
export function MeetingTitle({ meetingId, value }: { meetingId: string; value: string }) {
  const demo = useDemoMode();
  if (demo) return <DemoBlur>{value}</DemoBlur>;
  return (
    <InlineText
      value={value}
      nullable={false}
      maxLength={200}
      className="font-semibold text-2xl tracking-tight"
      onSave={(next) => updateMeetingTitle({ meetingId, title: next ?? "" })}
    />
  );
}
