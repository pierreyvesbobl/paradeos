"use client";

import { ArrowRight, Desktop, Prohibit, Trash, UsersThree } from "@phosphor-icons/react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { FkCombobox } from "@/components/inline/fk-combobox";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  assignDesktopSegments,
  createActivityRule,
  deleteActivityRule,
} from "@/lib/actions/desktop-activity";
import type { RuleRow } from "@/lib/desktop/sort-inbox";
import { formatDuration } from "@/lib/format";

type Group = {
  key: string;
  appBundleId: string | null;
  appName: string | null;
  urlHost: string | null;
  title: string | null;
  minutes: number;
  segmentIds: string[];
  days: number;
};

type RuleChoice = "none" | "site" | "title" | "app";

const SCOPE_LABEL: Record<RuleRow["scope"], string> = {
  app: "app",
  title_contains: "titre contient",
  title_starts: "titre commence par",
  url_host: "site",
  url_prefix: "adresse commence par",
};

/** Le mot le plus parlant d'un titre de fenêtre, pour préremplir une règle « contient ». */
function titleSeed(title: string | null): string {
  if (!title) return "";
  const parts = title.split(/\s[—–\-|·]\s/).map((p) => p.trim());
  return (parts[parts.length - 1] ?? title).slice(0, 80);
}

export function SortGroupRow({
  group,
  projects,
  canTeamRule,
}: {
  group: Group;
  projects: { id: string; name: string }[];
  canTeamRule: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const [choice, setChoice] = useState<RuleChoice>(group.urlHost ? "site" : "none");
  const [titlePattern, setTitlePattern] = useState(titleSeed(group.title));
  const [team, setTeam] = useState(false);

  function ruleInput(): {
    scope: RuleRow["scope"];
    pattern: string;
    appBundleId: string | null;
  } | null {
    if (choice === "site" && group.urlHost) {
      return { scope: "url_host", pattern: group.urlHost, appBundleId: null };
    }
    if (choice === "title" && titlePattern.trim()) {
      return {
        scope: "title_contains",
        pattern: titlePattern.trim(),
        appBundleId: group.appBundleId,
      };
    }
    if (choice === "app" && group.appBundleId) {
      return { scope: "app", pattern: group.appBundleId, appBundleId: null };
    }
    return null;
  }

  function apply(projectId: string | null) {
    startTransition(async () => {
      const rule = ruleInput();
      if (rule) {
        // La règle trie ce groupe et tout ce qui lui ressemble sur 30 jours.
        const res = await createActivityRule({
          ...rule,
          projectId,
          ignore: projectId === null,
          team,
        });
        if (!res.ok) {
          toast.error(res.message);
          return;
        }
      }
      const res = await assignDesktopSegments({ segmentIds: group.segmentIds, projectId });
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      toast.success(
        projectId
          ? `${formatDuration(group.minutes)} rangées${rule ? ", règle posée" : ""}.`
          : `Écarté${rule ? ", règle posée" : ""}.`,
      );
      router.refresh();
    });
  }

  const subject = group.urlHost ?? group.title ?? "Sans titre";

  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-3">
      <div className="min-w-0 flex-1 basis-64">
        <p className="flex items-center gap-1.5 truncate font-medium text-[13px] text-foreground">
          <Desktop size={13} weight="duotone" className="shrink-0 text-muted-foreground" />
          <span className="truncate">{group.appName ?? group.appBundleId ?? "App inconnue"}</span>
          <span className="truncate font-normal text-muted-foreground">· {subject}</span>
        </p>
        <p className="text-(--ds-text-tertiary) text-[12px] tabular-nums">
          {formatDuration(group.minutes)} · {group.days} jour{group.days > 1 ? "s" : ""}
          {group.urlHost && group.title ? ` · ${group.title}` : ""}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Select value={choice} onValueChange={(v) => setChoice(v as RuleChoice)} disabled={pending}>
          <SelectTrigger className="h-7 w-[150px] text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">Cette fois seulement</SelectItem>
            {group.urlHost ? <SelectItem value="site">Toujours ce site</SelectItem> : null}
            {group.title ? <SelectItem value="title">Toujours ce titre</SelectItem> : null}
            {group.appBundleId ? <SelectItem value="app">Toujours cette app</SelectItem> : null}
          </SelectContent>
        </Select>
        {choice === "title" ? (
          <Input
            value={titlePattern}
            onChange={(e) => setTitlePattern(e.target.value)}
            className="h-7 w-[160px] text-xs"
            placeholder="Mots du titre"
            aria-label="Le titre contient"
          />
        ) : null}
        {canTeamRule && choice !== "none" ? (
          <span className="inline-flex items-center gap-1 text-[12px] text-muted-foreground">
            <Checkbox
              id={`team-${group.key}`}
              checked={team}
              onCheckedChange={(v) => setTeam(v === true)}
            />
            <label htmlFor={`team-${group.key}`}>Équipe</label>
          </span>
        ) : null}
        <FkCombobox
          value={null}
          onValueChange={(id) => id && apply(id)}
          disabled={pending}
          placeholder="Ranger dans…"
          searchPlaceholder="Projet…"
          clearLabel={null}
          className="h-7 w-[220px] text-xs"
          options={projects.map((p) => ({ id: p.id, label: p.name }))}
        />
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1 text-xs"
          disabled={pending}
          onClick={() => apply(null)}
          title="Hors travail : jamais imputé"
        >
          <Prohibit size={12} />
          Écarter
        </Button>
      </div>
    </div>
  );
}

export function RulesList({ rules, canDeleteTeam }: { rules: RuleRow[]; canDeleteTeam: boolean }) {
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  if (rules.length === 0) {
    return (
      <p className="text-[13px] text-muted-foreground">
        Aucune règle pour l'instant : pose-en une depuis un groupe à trier.
      </p>
    );
  }

  function remove(id: string) {
    startTransition(async () => {
      const res = await deleteActivityRule({ id });
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      toast.success("Règle supprimée.");
      router.refresh();
    });
  }

  return (
    <div className="divide-y rounded-lg border bg-(--ds-bg-surface)">
      {rules.map((r) => (
        <div key={r.id} className="flex items-center gap-3 px-4 py-2 text-[13px]">
          {r.team ? (
            <UsersThree size={13} className="shrink-0 text-muted-foreground" aria-label="Équipe" />
          ) : null}
          <span className="text-muted-foreground">{SCOPE_LABEL[r.scope]}</span>
          <span className="truncate font-medium text-foreground">{r.pattern}</span>
          <ArrowRight size={12} className="shrink-0 text-muted-foreground" />
          <span className="truncate">
            {r.ignore ? "écarté" : (r.projectName ?? "projet supprimé")}
          </span>
          {!r.team || canDeleteTeam ? (
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto h-7 px-2"
              disabled={pending}
              onClick={() => remove(r.id)}
              aria-label="Supprimer la règle"
            >
              <Trash size={13} />
            </Button>
          ) : null}
        </div>
      ))}
    </div>
  );
}
