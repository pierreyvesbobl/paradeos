"use client";

import { Cloud, Key, Money, TerminalWindow } from "@phosphor-icons/react";
import { useSearchParams } from "next/navigation";
import { useCallback, useState } from "react";
import { ScrollArea, ScrollBar } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const TABS = [
  { value: "compta", label: "Compta", icon: Money },
  { value: "google", label: "Google", icon: Cloud },
  { value: "api", label: "API & LLM", icon: Key },
  { value: "claude", label: "Suivi du temps", icon: TerminalWindow },
] as const;
type TabValue = (typeof TABS)[number]["value"];

type Props = {
  compta: React.ReactNode;
  google: React.ReactNode;
  api: React.ReactNode;
  claude: React.ReactNode;
};

/**
 * Onglets de la page /settings/integrations. Persiste l'onglet actif
 * via `?tab=` pour les liens partageables et le retour de redirect
 * OAuth Google.
 */
export function IntegrationsTabs({ compta, google, api, claude }: Props) {
  const params = useSearchParams();
  const tabParam = params.get("tab");
  const initialValue: TabValue = TABS.some((t) => t.value === tabParam)
    ? (tabParam as TabValue)
    : "compta";
  // Switch client uniquement — voir project-tabs.tsx pour le rationale.
  const [value, setValue] = useState<TabValue>(initialValue);

  const handleChange = useCallback((next: string) => {
    setValue(next as TabValue);
    const sp = new URLSearchParams(window.location.search);
    if (next === "compta") sp.delete("tab");
    else sp.set("tab", next);
    const qs = sp.toString();
    const url = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    window.history.replaceState(null, "", url);
  }, []);

  const contents: Record<TabValue, React.ReactNode> = { compta, google, api, claude };

  return (
    <Tabs value={value} onValueChange={handleChange}>
      <ScrollArea>
        <TabsList className="mb-3 gap-1 bg-transparent">
          {TABS.map((t) => {
            const Icon = t.icon;
            return (
              <TabsTrigger
                key={t.value}
                value={t.value}
                className="rounded-full data-[state=active]:bg-primary data-[state=active]:text-primary-foreground data-[state=active]:shadow-none"
              >
                <Icon className="-ms-0.5 me-1.5 opacity-60" size={16} aria-hidden="true" />
                {t.label}
              </TabsTrigger>
            );
          })}
        </TabsList>
        <ScrollBar orientation="horizontal" />
      </ScrollArea>
      {TABS.map((t) => (
        <TabsContent key={t.value} value={t.value} className="space-y-6">
          {contents[t.value]}
        </TabsContent>
      ))}
    </Tabs>
  );
}
