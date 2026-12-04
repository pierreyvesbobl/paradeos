import { PageHeader } from "@/components/page-header";
import { PlanningView } from "./planning-view";
import { type Range, RapportView } from "./rapport-view";
import { TempsTabs } from "./temps-tabs";
import { TriView } from "./tri-view";

type SearchParams = Promise<{ tab?: string; range?: Range; week?: string; day?: string }>;

export default async function TempsPage({ searchParams }: { searchParams: SearchParams }) {
  const { tab, range, week, day } = await searchParams;
  const activeTab = tab === "rapport" ? "rapport" : tab === "tri" ? "tri" : "planning";

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Time tracking"
        title="Time tracking"
        description="Planification du calendrier, suivi du temps et rentabilité par projet."
      />

      <TempsTabs current={activeTab} />

      {activeTab === "planning" ? (
        <PlanningView week={week} />
      ) : activeTab === "tri" ? (
        <TriView day={day} />
      ) : (
        <RapportView range={range} week={week} />
      )}
    </div>
  );
}
