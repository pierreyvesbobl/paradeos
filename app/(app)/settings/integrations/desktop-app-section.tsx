import { DownloadSimple } from "@phosphor-icons/react/dist/ssr";
import { and, desc, eq, gte, isNotNull, sql } from "drizzle-orm";
import { desktopActivity, desktopDevices } from "@/db/schema/desktop-activity";
import { db } from "@/lib/db/server";
import { getDesktopConfig } from "@/lib/desktop/config";
import { DESKTOP_DOWNLOAD_URL, DESKTOP_LATEST_VERSION } from "@/lib/desktop/release";
import { formatRelativeShort } from "@/lib/format";
import { DesktopPrivacySettings } from "./desktop-privacy-settings";

/**
 * App Mac « Parade Temps » (desktop/) : téléchargement, appareils de
 * l'utilisateur, niveaux de capture par app. Tout ici est personnel.
 */
export async function DesktopAppSection({ userId }: { userId: string }) {
  const conn = await db();
  const [devices, config, recentApps] = await Promise.all([
    conn
      .select()
      .from(desktopDevices)
      .where(eq(desktopDevices.userId, userId))
      .orderBy(desc(desktopDevices.lastSeenAt)),
    getDesktopConfig(conn, userId),
    // Apps vues ces 14 derniers jours, pour en régler la capture sans taper de bundle id.
    conn
      .select({
        bundleId: desktopActivity.appBundleId,
        name: sql<string | null>`max(${desktopActivity.appName})`,
      })
      .from(desktopActivity)
      .where(
        and(
          eq(desktopActivity.userId, userId),
          isNotNull(desktopActivity.appBundleId),
          gte(desktopActivity.startedAt, new Date(Date.now() - 14 * 86_400_000)),
        ),
      )
      .groupBy(desktopActivity.appBundleId)
      .orderBy(
        sql`sum(extract(epoch from (${desktopActivity.endedAt} - ${desktopActivity.startedAt}))) desc`,
      )
      .limit(40),
  ]);

  return (
    <section className="rounded-lg border bg-card p-6">
      <header className="mb-4 space-y-1">
        <h2 className="font-medium text-sm">App Mac Parade Temps · suivi automatique</h2>
        <p className="text-muted-foreground text-xs">
          L'app relève l'app au premier plan, le titre de la fenêtre et l'adresse de l'onglet actif,
          sans extension ni capture d'écran. Parade OS propose un projet pour chaque séance ; tu
          valides ta journée dans /temps. Chacun ne voit que ses propres relevés, dont le détail est
          effacé 7 jours après validation.
        </p>
      </header>

      <div className="space-y-5 text-[13px]">
        <div className="space-y-2">
          <a
            href={DESKTOP_DOWNLOAD_URL}
            className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 font-medium hover:bg-(--ds-bg-hover)"
          >
            <DownloadSimple size={14} />
            Télécharger la version {DESKTOP_LATEST_VERSION}
          </a>
          <ol className="list-decimal space-y-0.5 pl-5 text-muted-foreground text-xs">
            <li>Dézipper, glisser Parade Temps dans Applications.</li>
            <li>
              Première ouverture : clic droit sur l'app, puis Ouvrir (elle n'est pas notarisée par
              Apple, c'est voulu).
            </li>
            <li>Autoriser l'Accessibilité, puis l'Automatisation de chaque navigateur demandée.</li>
            <li>Menu de l'icône horloge : Se connecter à Parade OS.</li>
          </ol>
        </div>

        <div className="space-y-1">
          <h3 className="font-medium text-xs uppercase tracking-wide text-muted-foreground">
            Tes appareils
          </h3>
          {devices.length === 0 ? (
            <p className="text-muted-foreground text-xs">Aucun Mac connecté pour l'instant.</p>
          ) : (
            <ul className="space-y-0.5">
              {devices.map((d) => (
                <li key={d.id} className="text-xs">
                  <span className="font-medium">{d.name ?? "Mac"}</span>
                  <span className="text-muted-foreground">
                    {" "}
                    · v{d.appVersion ?? "?"} · vu {formatRelativeShort(d.lastSeenAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="space-y-2">
          <h3 className="font-medium text-xs uppercase tracking-wide text-muted-foreground">
            Capture par app
          </h3>
          <DesktopPrivacySettings
            rules={config.privacy.map((p) => ({
              bundleId: p.bundleId,
              name: p.name,
              level: p.level,
              isDefault: p.isDefault,
            }))}
            recentApps={recentApps
              .filter((a): a is { bundleId: string; name: string | null } => a.bundleId !== null)
              .map((a) => ({ bundleId: a.bundleId, name: a.name }))}
          />
        </div>
      </div>
    </section>
  );
}
