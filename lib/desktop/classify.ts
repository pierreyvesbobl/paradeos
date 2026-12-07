import { gitRemoteBasename, normalizeGitRemote } from "@/lib/git/remote";
import {
  decideProject,
  type NamedProject,
  type ProjectSignal,
  titleSignals,
} from "@/lib/meetings/project-signals";
import { foldName } from "@/lib/repos/link";

/**
 * Rattachement d'un segment d'activité de l'app Mac (app, titre, URL) à un
 * projet. Règles pures ; la collecte en base vit dans classify-db.ts.
 *
 * Ordre :
 *  1. Les règles posées par l'humain (personnelles, puis d'équipe) : une
 *     règle qui correspond est sûre, elle affecte ou écarte.
 *  2. Les indices déjà connus de Parade OS, cumulés par `decideProject`
 *     (0,8 et aucun rival au-dessus de 0,3) : dépôt GitHub ouvert, site
 *     déployé d'un dépôt (<dépôt>.vercel.app…), dépôt
 *     nommé dans un éditeur ou un terminal, Claude Code actif au même moment
 *     sur un projet, visio pendant un rendez-vous rattaché, nom de projet ou
 *     de client dans le titre.
 *  3. Sinon le segment reste « à trier ».
 *
 * Rien ici n'écrit de temps réalisé : on propose, l'humain valide.
 */

export type DesktopSignalKind =
  | "repo_url"
  | "repo_host"
  | "repo_title"
  | "claude_code"
  | "calendar"
  | "title_project"
  | "title_entity";

export const DESKTOP_SIGNAL_WEIGHT: Record<DesktopSignalKind, number> = {
  /** github.com/<org>/<repo> d'un dépôt relié : on est dans ce projet. */
  repo_url: 0.9,
  /** Site déployé d'un dépôt relié (<dépôt>.vercel.app, aperçus compris). */
  repo_host: 0.9,
  /** Éditeur ou terminal dont le titre nomme un dépôt relié. */
  repo_title: 0.8,
  /** Claude Code travaille sur ce projet au même moment (éditeur/terminal). */
  claude_code: 0.8,
  /** Visio ouverte pendant un rendez-vous rattaché à ce projet. */
  calendar: 0.9,
  title_project: 0.8,
  title_entity: 0.5,
};

/**
 * Nom d'un client qui n'a qu'un projet ouvert : ici on propose seulement
 * (l'humain valide sa journée), on peut donc rattacher sur ce seul indice,
 * là où les réunions s'arrêtent à 0,6.
 */
const TITLE_SOLE_ENTITY = 0.8;

/** Claude Code actif pendant qu'on lit autre chose : un indice, pas une preuve. */
const CLAUDE_CODE_WEAK = 0.4;

export const SIGNAL_LABEL: Record<DesktopSignalKind | "rule", string> = {
  rule: "règle",
  repo_url: "dépôt GitHub relié",
  repo_host: "site déployé du dépôt",
  repo_title: "dépôt ouvert dans l'éditeur",
  claude_code: "Claude Code sur ce projet",
  calendar: "rendez-vous rattaché",
  title_project: "nom du projet dans le titre",
  title_entity: "nom du client dans le titre",
};

export type DesktopSegment = {
  startedAt: Date;
  endedAt: Date;
  appBundleId: string | null;
  appName: string | null;
  windowTitle: string | null;
  urlHost: string | null;
  urlPath: string | null;
};

export type RuleScope = "app" | "title_contains" | "title_starts" | "url_host" | "url_prefix";

export type ClassifierRule = {
  id: string;
  userId: string | null;
  scope: RuleScope;
  pattern: string;
  appBundleId: string | null;
  projectId: string | null;
  taskId: string | null;
  ignore: boolean;
  priority: number;
};

export type TimedProject = { projectId: string; startedAt: Date; endedAt: Date };

export type ClassifierContext = {
  /** Règles actives de l'utilisateur et de l'équipe. */
  rules: ClassifierRule[];
  /** Dépôts reliés : clé normalisée (cf. lib/git/remote.ts) → projet. */
  repos: { remote: string; projectId: string }[];
  /** Segments Claude Code rattachés à un projet, sur la période. */
  claudeCode: TimedProject[];
  /** Créneaux de rendez-vous rattachés à un projet, sur la période. */
  calendar: TimedProject[];
  openProjects: NamedProject[];
};

export type Classification =
  | {
      status: "suggested";
      projectId: string;
      taskId: string | null;
      ruleId: string | null;
      score: number;
      reasons: string[];
    }
  | { status: "ignored"; ruleId: string; reasons: string[] }
  | { status: "unmatched"; reasons: string[] };

/** Éditeurs de code et terminaux : leur titre nomme le dossier ouvert. */
const DEV_APPS = new Set([
  "com.microsoft.vscode",
  "com.todesktop.230313mzl4w4u92", // Cursor
  "com.exafunction.windsurf",
  "dev.zed.zed",
  "com.apple.dt.xcode",
  "com.jetbrains.intellij",
  "com.jetbrains.webstorm",
  "com.jetbrains.pycharm",
  "com.sublimetext.4",
  "com.apple.terminal",
  "com.googlecode.iterm2",
  "com.mitchellh.ghostty",
  "dev.warp.warp-stable",
  "net.kovidgoyal.kitty",
  "com.github.wez.wezterm",
  "com.cmuxterm.app",
]);

export function isDevApp(bundleId: string | null): boolean {
  return !!bundleId && DEV_APPS.has(bundleId.toLowerCase());
}

/** Hôtes de visio : un rendez-vous en cours y trouve son projet. */
const MEETING_HOSTS = [
  "meet.google.com",
  "zoom.us",
  "teams.microsoft.com",
  "teams.live.com",
  "whereby.com",
];
const MEETING_APPS = new Set([
  "us.zoom.xos",
  "com.microsoft.teams2",
  "com.microsoft.teams",
  "com.apple.facetime",
]);

export function isMeeting(seg: Pick<DesktopSegment, "urlHost" | "appBundleId">): boolean {
  const host = seg.urlHost?.toLowerCase() ?? "";
  if (MEETING_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return true;
  return !!seg.appBundleId && MEETING_APPS.has(seg.appBundleId.toLowerCase());
}

function hostMatches(host: string, pattern: string): boolean {
  const h = host.toLowerCase().replace(/^www\./, "");
  const p = pattern
    .toLowerCase()
    .replace(/^www\./, "")
    .trim();
  return !!p && (h === p || h.endsWith(`.${p}`));
}

/** URL comparable : hôte sans www + chemin, minuscules, sans slash final. */
export function urlKey(host: string | null, path: string | null): string | null {
  if (!host) return null;
  const h = host.toLowerCase().replace(/^www\./, "");
  const p = (path ?? "").toLowerCase().replace(/\/+$/, "");
  return `${h}${p}`;
}

/** La règle s'applique-t-elle à ce segment ? */
export function ruleMatches(rule: ClassifierRule, seg: DesktopSegment): boolean {
  if (rule.appBundleId && rule.appBundleId.toLowerCase() !== seg.appBundleId?.toLowerCase()) {
    return false;
  }
  const pattern = rule.pattern.trim();
  if (!pattern) return false;
  switch (rule.scope) {
    case "app":
      return pattern.toLowerCase() === seg.appBundleId?.toLowerCase();
    case "title_contains": {
      // Tous les mots, dans n'importe quel ordre (« salon teams » = « teams salon »).
      const title = foldName(seg.windowTitle ?? "");
      const words = foldName(pattern).split(" ").filter(Boolean);
      return words.length > 0 && words.every((w) => title.includes(w));
    }
    case "title_starts":
      return foldName(seg.windowTitle ?? "").startsWith(foldName(pattern));
    case "url_host":
      return !!seg.urlHost && hostMatches(seg.urlHost, pattern);
    case "url_prefix": {
      const key = urlKey(seg.urlHost, seg.urlPath);
      const p = pattern
        .toLowerCase()
        .replace(/^[a-z]+:\/\//, "")
        .replace(/^www\./, "")
        .replace(/\/+$/, "");
      return !!key && !!p && key.startsWith(p);
    }
  }
}

/** Les règles d'une portée précise passent avant celles qui couvrent une app entière. */
const SCOPE_RANK: Record<RuleScope, number> = {
  url_prefix: 4,
  title_starts: 3,
  title_contains: 3,
  url_host: 2,
  app: 1,
};

/** Ordre d'application : personnelles d'abord, puis priorité, puis précision. */
export function sortRules(rules: ClassifierRule[]): ClassifierRule[] {
  return [...rules].sort(
    (a, b) =>
      Number(b.userId !== null) - Number(a.userId !== null) ||
      b.priority - a.priority ||
      SCOPE_RANK[b.scope] - SCOPE_RANK[a.scope] ||
      b.pattern.length - a.pattern.length,
  );
}

function overlaps(seg: DesktopSegment, t: TimedProject): boolean {
  return t.startedAt < seg.endedAt && t.endedAt > seg.startedAt;
}

/** github.com/org/repo/… → clé normalisée `github.com/org/repo`. */
export function repoFromUrl(host: string | null, path: string | null): string | null {
  if (!host || !path) return null;
  const h = host.toLowerCase().replace(/^www\./, "");
  if (!["github.com", "gitlab.com", "bitbucket.org"].includes(h)) return null;
  const [owner, repo] = path.split("/").filter(Boolean);
  if (!owner || !repo) return null;
  return normalizeGitRemote(`${h}/${owner}/${repo}`);
}

/** Hébergeurs dont le sous-domaine porte le nom du projet déployé. */
const DEPLOY_HOSTS = [
  "vercel.app",
  "netlify.app",
  "pages.dev",
  "fly.dev",
  "onrender.com",
  "railway.app",
  "up.railway.app",
  "herokuapp.com",
  "web.app",
  "firebaseapp.com",
];

/**
 * Le site est-il le déploiement de ce dépôt ? `paradeos.vercel.app`, ou un
 * aperçu `paradeos-git-main-equipe.vercel.app` / `paradeos-k3j2h-equipe.vercel.app`
 * (préfixe accepté seulement pour un nom assez long pour ne pas être banal).
 */
export function hostDeploysRepo(host: string | null, remote: string): boolean {
  if (!host) return false;
  const h = host.toLowerCase();
  const suffix = DEPLOY_HOSTS.find((d) => h.endsWith(`.${d}`));
  if (!suffix) return false;
  const label =
    h
      .slice(0, -suffix.length - 1)
      .split(".")
      .pop() ?? "";
  const base = gitRemoteBasename(remote).toLowerCase();
  if (base.length < 3) return false;
  return label === base || (base.length >= 6 && label.startsWith(`${base}-`));
}

/** Le titre contient-il le nom de dossier du dépôt comme mot entier ? */
function titleNamesRepo(title: string, remote: string): boolean {
  const base = foldName(gitRemoteBasename(remote));
  if (base.length < 3) return false;
  return ` ${foldName(title)} `.includes(` ${base} `);
}

/** Le projet est-il le seul projet ouvert de son client ? */
function soleProjectOfEntity(projectId: string, projects: NamedProject[]): boolean {
  const entityId = projects.find((p) => p.id === projectId)?.entityId;
  if (!entityId) return false;
  return projects.filter((p) => p.entityId === entityId).length === 1;
}

export function desktopSignals(
  seg: DesktopSegment,
  ctx: ClassifierContext,
): ProjectSignal<DesktopSignalKind>[] {
  const out: ProjectSignal<DesktopSignalKind>[] = [];
  const dev = isDevApp(seg.appBundleId);

  const urlRepo = repoFromUrl(seg.urlHost, seg.urlPath);
  if (urlRepo) {
    for (const r of ctx.repos) {
      if (r.remote === urlRepo) {
        out.push({
          projectId: r.projectId,
          kind: "repo_url",
          weight: DESKTOP_SIGNAL_WEIGHT.repo_url,
        });
      }
    }
  }

  if (seg.urlHost) {
    for (const r of ctx.repos) {
      if (hostDeploysRepo(seg.urlHost, r.remote)) {
        out.push({
          projectId: r.projectId,
          kind: "repo_host",
          weight: DESKTOP_SIGNAL_WEIGHT.repo_host,
        });
      }
    }
  }

  if (dev && seg.windowTitle) {
    for (const r of ctx.repos) {
      if (titleNamesRepo(seg.windowTitle, r.remote)) {
        out.push({
          projectId: r.projectId,
          kind: "repo_title",
          weight: DESKTOP_SIGNAL_WEIGHT.repo_title,
        });
      }
    }
  }

  const claude = new Set(ctx.claudeCode.filter((c) => overlaps(seg, c)).map((c) => c.projectId));
  for (const projectId of claude) {
    // Plusieurs sessions sur des projets différents : le poids se partage.
    const weight = (dev ? DESKTOP_SIGNAL_WEIGHT.claude_code : CLAUDE_CODE_WEAK) / claude.size;
    out.push({ projectId, kind: "claude_code", weight });
  }

  if (isMeeting(seg)) {
    const cal = new Set(ctx.calendar.filter((c) => overlaps(seg, c)).map((c) => c.projectId));
    for (const projectId of cal) {
      out.push({ projectId, kind: "calendar", weight: DESKTOP_SIGNAL_WEIGHT.calendar / cal.size });
    }
  }

  if (seg.windowTitle) {
    for (const s of titleSignals(seg.windowTitle, ctx.openProjects)) {
      if (s.kind === "title_project") {
        out.push({ projectId: s.projectId, kind: s.kind, weight: s.weight });
      } else if (s.kind === "title_entity") {
        const sole = soleProjectOfEntity(s.projectId, ctx.openProjects);
        out.push({
          projectId: s.projectId,
          kind: s.kind,
          weight: sole ? TITLE_SOLE_ENTITY : s.weight,
        });
      }
    }
  }
  return out;
}

export function classifySegment(seg: DesktopSegment, ctx: ClassifierContext): Classification {
  for (const rule of sortRules(ctx.rules)) {
    if (!ruleMatches(rule, seg)) continue;
    if (rule.ignore) return { status: "ignored", ruleId: rule.id, reasons: [SIGNAL_LABEL.rule] };
    if (rule.projectId) {
      return {
        status: "suggested",
        projectId: rule.projectId,
        taskId: rule.taskId,
        ruleId: rule.id,
        score: 1,
        reasons: [SIGNAL_LABEL.rule],
      };
    }
  }
  const decision = decideProject(desktopSignals(seg, ctx));
  if (!decision) return { status: "unmatched", reasons: [] };
  return {
    status: "suggested",
    projectId: decision.projectId,
    taskId: null,
    ruleId: null,
    score: Math.min(decision.score, 1),
    reasons: decision.reasons.map((k) => SIGNAL_LABEL[k]),
  };
}
