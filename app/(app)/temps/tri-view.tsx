import { Desktop } from "@phosphor-icons/react/dist/ssr";
import { asc, notInArray } from "drizzle-orm";
import { EmptyState } from "@/components/empty-state";
import Link from "@/components/link";
import { projects } from "@/db/schema/projects";
import { getUserRole } from "@/lib/auth/admin";
import { requireUser } from "@/lib/auth/server";
import { db } from "@/lib/db/server";
import { DAY_RE, parisDate, parisDayBounds } from "@/lib/desktop/day";
import { getSortInbox, listActivityRules } from "@/lib/desktop/sort-inbox";
import { formatDuration } from "@/lib/format";
import { CLOSED_STATUSES } from "@/lib/repos/link";
import { RulesList, SortGroupRow } from "./tri-rows";

/** Fenêtre par défaut de l'onglet Tri. */
const DEFAULT_DAYS = 14;

/**
 * Onglet Tri : ce que l'app Mac a capté sans savoir où le ranger. On trie
 * par groupe (une app, un site, un titre), et on pose au passage la règle
 * qui rangera les suivants : le tri d'aujourd'hui allège celui de demain.
 */
export async function TriView({ day }: { day?: string }) {
  const user = await requireUser();
  const conn = await db();
  const range =
    day && DAY_RE.test(day)
      ? parisDayBounds(day)
      : {
          start: parisDayBounds(parisDate(new Date(Date.now() - DEFAULT_DAYS * 86_400_000))).start,
          end: parisDayBounds(parisDate()).end,
        };

  const [groups, rules, openProjects, role] = await Promise.all([
    getSortInbox(conn, user.id, range.start, range.end),
    listActivityRules(conn, user.id),
    conn
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(notInArray(projects.status, [...CLOSED_STATUSES]))
      .orderBy(asc(projects.name)),
    getUserRole(user.id),
  ]);
  const total = groups.reduce((sum, g) => sum + g.minutes, 0);

  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <div className="flex flex-wrap items-baseline gap-3">
          <h2 className="font-semibold text-[16px] text-foreground">
            À trier{" "}
            {day && DAY_RE.test(day)
              ? `le ${day.split("-").reverse().join("/")}`
              : `sur ${DEFAULT_DAYS} jours`}
          </h2>
          {total > 0 ? (
            <span className="text-(--ds-text-tertiary) text-[13px] tabular-nums">
              {formatDuration(total)} · {groups.length} groupe{groups.length > 1 ? "s" : ""}
            </span>
          ) : null}
          {day ? (
            <Link
              href="/temps?tab=tri"
              className="text-[13px] text-muted-foreground hover:underline"
            >
              Voir {DEFAULT_DAYS} jours
            </Link>
          ) : null}
        </div>
        {groups.length === 0 ? (
          <EmptyState
            icon={Desktop}
            title="Rien à trier"
            description="Tout ce que l'app Mac a capté est rattaché à un projet ou écarté. Les blocs proposés attendent dans le planning, à valider."
          />
        ) : (
          <div className="divide-y rounded-lg border bg-(--ds-bg-surface)">
            {groups.map((g) => (
              <SortGroupRow
                key={g.key}
                group={{
                  key: g.key,
                  appBundleId: g.appBundleId,
                  appName: g.appName,
                  urlHost: g.urlHost,
                  title: g.title,
                  minutes: g.minutes,
                  segmentIds: g.segmentIds,
                  days: g.days.length,
                }}
                projects={openProjects}
                canTeamRule={role === "admin"}
              />
            ))}
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="font-semibold text-[16px] text-foreground">Règles de classement</h2>
        <p className="max-w-2xl text-[13px] text-muted-foreground">
          Appliquées avant les indices automatiques (dépôt relié, Claude Code, agenda, nom de projet
          dans le titre). Les tiennes passent avant celles de l'équipe.
        </p>
        <RulesList rules={rules} canDeleteTeam={role === "admin"} />
      </section>
    </div>
  );
}
