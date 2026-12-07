import { describe, expect, it } from "vitest";
import {
  type ClassifierContext,
  type ClassifierRule,
  classifySegment,
  type DesktopSegment,
  hostDeploysRepo,
  repoFromUrl,
  ruleMatches,
} from "./classify";

const at = (h: number, min = 0) => new Date(Date.UTC(2026, 11, 4, h, min));

function seg(partial: Partial<DesktopSegment>): DesktopSegment {
  return {
    startedAt: at(9),
    endedAt: at(9, 10),
    appBundleId: "com.google.chrome",
    appName: "Google Chrome",
    windowTitle: null,
    urlHost: null,
    urlPath: null,
    ...partial,
  };
}

const empty: ClassifierContext = {
  rules: [],
  repos: [],
  claudeCode: [],
  calendar: [],
  openProjects: [],
};

function rule(partial: Partial<ClassifierRule>): ClassifierRule {
  return {
    id: crypto.randomUUID(),
    userId: "u1",
    scope: "app",
    pattern: "",
    appBundleId: null,
    projectId: "p1",
    taskId: null,
    ignore: false,
    priority: 0,
    ...partial,
  };
}

describe("règles", () => {
  it("contient : tous les mots, dans n'importe quel ordre, sans accent", () => {
    const r = rule({ scope: "title_contains", pattern: "salon équipe" });
    expect(ruleMatches(r, seg({ windowTitle: "Equipe — Salon principal" }))).toBe(true);
    expect(ruleMatches(r, seg({ windowTitle: "Salon principal" }))).toBe(false);
  });

  it("hôte : sous-domaines compris, www ignoré", () => {
    const r = rule({ scope: "url_host", pattern: "figma.com" });
    expect(ruleMatches(r, seg({ urlHost: "www.figma.com" }))).toBe(true);
    expect(ruleMatches(r, seg({ urlHost: "embed.figma.com" }))).toBe(true);
    expect(ruleMatches(r, seg({ urlHost: "notfigma.com" }))).toBe(false);
  });

  it("préfixe d'URL", () => {
    const r = rule({ scope: "url_prefix", pattern: "https://app.dougs.fr/107610" });
    expect(ruleMatches(r, seg({ urlHost: "app.dougs.fr", urlPath: "/107610/sales" }))).toBe(true);
    expect(ruleMatches(r, seg({ urlHost: "app.dougs.fr", urlPath: "/99/sales" }))).toBe(false);
  });

  it("restreinte à une app", () => {
    const r = rule({
      scope: "title_contains",
      pattern: "thermigo",
      appBundleId: "com.figma.desktop",
    });
    expect(ruleMatches(r, seg({ windowTitle: "Thermigo maquettes" }))).toBe(false);
    expect(
      ruleMatches(r, seg({ appBundleId: "com.figma.Desktop", windowTitle: "Thermigo maquettes" })),
    ).toBe(true);
  });

  it("la règle personnelle passe avant la règle d'équipe, la précise avant l'app entière", () => {
    const team = rule({
      userId: null,
      scope: "url_host",
      pattern: "github.com",
      projectId: "team",
    });
    const app = rule({ scope: "app", pattern: "com.google.chrome", projectId: "app" });
    const precise = rule({
      scope: "url_prefix",
      pattern: "github.com/parade",
      projectId: "precise",
    });
    const ctx = { ...empty, rules: [team, app, precise] };
    const out = classifySegment(seg({ urlHost: "github.com", urlPath: "/parade/x" }), ctx);
    expect(out).toMatchObject({ status: "suggested", projectId: "precise", score: 1 });
  });

  it("une règle « écarter » sort le segment du travail", () => {
    const r = rule({ scope: "url_host", pattern: "youtube.com", projectId: null, ignore: true });
    const out = classifySegment(seg({ urlHost: "www.youtube.com" }), { ...empty, rules: [r] });
    expect(out.status).toBe("ignored");
  });
});

describe("indices", () => {
  const repos = [
    { remote: "github.com/parade/paradeos", projectId: "paradeos" },
    { remote: "github.com/parade/thermigo-landing", projectId: "thermigo" },
  ];

  it("dépôt GitHub relié ouvert dans le navigateur", () => {
    expect(repoFromUrl("github.com", "/Parade/ParadeOS/pull/12")).toBe(
      "github.com/parade/paradeos",
    );
    const out = classifySegment(seg({ urlHost: "github.com", urlPath: "/parade/paradeos/pulls" }), {
      ...empty,
      repos,
    });
    expect(out).toMatchObject({ status: "suggested", projectId: "paradeos" });
  });

  it("nom du client seul : rattache s'il n'a qu'un projet ouvert", () => {
    const ocea = {
      id: "ocea",
      name: "Groupe Océa - Formation",
      entityId: "e1",
      entityName: "Groupe Océa",
    };
    const claude = seg({
      appBundleId: "com.anthropic.claudefordesktop",
      windowTitle: "Notes Océa - Claude",
    });
    expect(classifySegment(claude, { ...empty, openProjects: [ocea] })).toMatchObject({
      status: "suggested",
      projectId: "ocea",
    });
    const other = { ...ocea, id: "ocea2", name: "Groupe Océa - Site" };
    expect(classifySegment(claude, { ...empty, openProjects: [ocea, other] }).status).toBe(
      "unmatched",
    );
  });

  it("site déployé d'un dépôt relié, aperçus compris", () => {
    const remote = "github.com/parade/thermigo-landing";
    expect(hostDeploysRepo("thermigo-landing.vercel.app", remote)).toBe(true);
    expect(hostDeploysRepo("thermigo-landing-git-main-parade.vercel.app", remote)).toBe(true);
    expect(hostDeploysRepo("thermigo-landing.example.com", remote)).toBe(false);
    expect(hostDeploysRepo("autre-thermigo-landing.vercel.app", remote)).toBe(false);
    const out = classifySegment(seg({ urlHost: "thermigo-landing.vercel.app", urlPath: "/" }), {
      ...empty,
      repos,
    });
    expect(out).toMatchObject({
      status: "suggested",
      projectId: "thermigo",
      reasons: ["site déployé du dépôt"],
    });
  });

  it("dépôt nommé dans le titre d'un éditeur, pas dans celui d'un navigateur", () => {
    const ctx = { ...empty, repos };
    const editor = seg({
      appBundleId: "com.microsoft.VSCode",
      windowTitle: "page.tsx — thermigo-landing",
    });
    expect(classifySegment(editor, ctx)).toMatchObject({ projectId: "thermigo" });
    const browser = seg({ windowTitle: "thermigo-landing - Google Search" });
    expect(classifySegment(browser, ctx).status).toBe("unmatched");
  });

  it("Claude Code sur un projet au même moment, dans le terminal", () => {
    const ctx = {
      ...empty,
      claudeCode: [{ projectId: "paradeos", startedAt: at(8, 50), endedAt: at(9, 5) }],
    };
    const term = seg({ appBundleId: "com.mitchellh.ghostty", windowTitle: "zsh" });
    expect(classifySegment(term, ctx)).toMatchObject({ projectId: "paradeos" });
    // Dans le navigateur, c'est un indice faible : pas assez seul.
    expect(classifySegment(seg({ windowTitle: "Gmail" }), ctx).status).toBe("unmatched");
  });

  it("visio pendant un rendez-vous rattaché", () => {
    const ctx = {
      ...empty,
      calendar: [{ projectId: "gpas", startedAt: at(9), endedAt: at(10) }],
    };
    expect(
      classifySegment(seg({ urlHost: "meet.google.com", urlPath: "/abc" }), ctx),
    ).toMatchObject({
      projectId: "gpas",
    });
    expect(classifySegment(seg({ urlHost: "notion.so" }), ctx).status).toBe("unmatched");
  });

  it("nom de projet dans le titre", () => {
    const ctx = {
      ...empty,
      openProjects: [{ id: "auto", name: "Autoradio", entityId: null, entityName: null }],
    };
    const out = classifySegment(
      seg({ appBundleId: "com.figma.Desktop", windowTitle: "Autoradio – Maquettes v3" }),
      ctx,
    );
    expect(out).toMatchObject({ status: "suggested", projectId: "auto" });
  });

  it("deux projets concurrents : rien n'est proposé", () => {
    const ctx = {
      ...empty,
      openProjects: [
        { id: "a", name: "Autoradio", entityId: null, entityName: null },
        { id: "b", name: "Thermigo", entityId: null, entityName: null },
      ],
    };
    const out = classifySegment(seg({ windowTitle: "Autoradio vs Thermigo — comparatif" }), ctx);
    expect(out.status).toBe("unmatched");
  });
});
