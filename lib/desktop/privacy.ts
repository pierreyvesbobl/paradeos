/**
 * Niveaux de capture par app, à la TraceTime : `full` garde tout,
 * `anonymous` garde le nom de l'app mais ni titre ni URL, `excluded` ne
 * garde rien. Appliqués par l'app Mac et réappliqués à l'ingestion.
 */
export type PrivacyLevel = "full" | "anonymous" | "excluded";

export type CapturedFields = {
  appBundleId?: string | null;
  appName?: string | null;
  windowTitle?: string | null;
  urlHost?: string | null;
  urlPath?: string | null;
};

/** Apps exclues d'office tant que l'utilisateur n'a rien réglé. */
export const DEFAULT_EXCLUDED_APPS: { bundleId: string; name: string }[] = [
  { bundleId: "com.1password.1password", name: "1Password" },
  { bundleId: "com.bitwarden.desktop", name: "Bitwarden" },
  { bundleId: "com.apple.keychainaccess", name: "Trousseau d'accès" },
  { bundleId: "com.apple.Passwords", name: "Mots de passe" },
];

export function defaultPrivacyLevel(bundleId: string | null | undefined): PrivacyLevel {
  if (!bundleId) return "full";
  const b = bundleId.toLowerCase();
  return DEFAULT_EXCLUDED_APPS.some((a) => a.bundleId.toLowerCase() === b) ? "excluded" : "full";
}

/**
 * Les champs à enregistrer, ou null si le segment ne doit pas être gardé.
 * `level` absent = rien de réglé pour cette app : le défaut s'applique.
 */
export function applyPrivacy(
  s: CapturedFields,
  level: PrivacyLevel | undefined,
): Required<CapturedFields> | null {
  const effective = level ?? defaultPrivacyLevel(s.appBundleId);
  if (effective === "excluded") return null;
  const base = { appBundleId: s.appBundleId ?? null, appName: s.appName ?? null };
  if (effective === "anonymous") {
    return { ...base, windowTitle: null, urlHost: null, urlPath: null };
  }
  return {
    ...base,
    windowTitle: s.windowTitle ?? null,
    urlHost: s.urlHost ?? null,
    urlPath: s.urlPath ?? null,
  };
}
