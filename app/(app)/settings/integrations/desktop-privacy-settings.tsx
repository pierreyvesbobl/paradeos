"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { FkCombobox } from "@/components/inline/fk-combobox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { setAppPrivacy } from "@/lib/actions/desktop-activity";

type Level = "full" | "anonymous" | "excluded";

const LEVEL_LABEL: Record<Level, string> = {
  full: "Complet",
  anonymous: "Anonyme (app seule)",
  excluded: "Exclu",
};

/**
 * Niveaux de capture par app : complet, anonyme (le nom de l'app sans
 * titre ni adresse), exclu (rien). Passer en anonyme ou exclu efface aussi
 * ce qui a déjà été capté de cette app.
 */
export function DesktopPrivacySettings({
  rules,
  recentApps,
}: {
  rules: { bundleId: string; name: string | null; level: Level; isDefault: boolean }[];
  recentApps: { bundleId: string; name: string | null }[];
}) {
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  function set(bundleId: string, name: string | null, level: Level) {
    startTransition(async () => {
      const res = await setAppPrivacy({ appBundleId: bundleId, appName: name, level });
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      toast.success(`${name ?? bundleId} : ${LEVEL_LABEL[level].toLowerCase()}.`);
      router.refresh();
    });
  }

  const known = new Set(rules.map((r) => r.bundleId.toLowerCase()));
  const candidates = recentApps.filter((a) => !known.has(a.bundleId.toLowerCase()));

  return (
    <div className="space-y-2">
      <ul className="divide-y rounded-md border">
        {rules.map((r) => (
          <li key={r.bundleId} className="flex items-center gap-3 px-3 py-1.5 text-xs">
            <span className="min-w-0 flex-1 truncate">
              <span className="font-medium">{r.name ?? r.bundleId}</span>
              {r.isDefault ? <span className="text-muted-foreground"> · par défaut</span> : null}
            </span>
            <Select
              value={r.level}
              onValueChange={(v) => set(r.bundleId, r.name, v as Level)}
              disabled={pending}
            >
              <SelectTrigger className="h-7 w-[170px] text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(LEVEL_LABEL) as Level[]).map((l) => (
                  <SelectItem key={l} value={l}>
                    {LEVEL_LABEL[l]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </li>
        ))}
      </ul>
      {candidates.length > 0 ? (
        <FkCombobox
          value={null}
          onValueChange={(id) => {
            const app = candidates.find((a) => a.bundleId === id);
            if (app) set(app.bundleId, app.name, "anonymous");
          }}
          disabled={pending}
          placeholder="Rendre une app anonyme…"
          searchPlaceholder="App vue récemment…"
          clearLabel={null}
          className="h-7 w-[260px] text-xs"
          options={candidates.map((a) => ({ id: a.bundleId, label: a.name ?? a.bundleId }))}
        />
      ) : null}
    </div>
  );
}
