import "server-only";

import { eq } from "drizzle-orm";
import { appSettings } from "@/db/schema/app-settings";
import { db } from "@/lib/db/server";

export const SETTING_KEYS = {
  /**
   * Clé API OpenRouter (https://openrouter.ai). Donne accès à Claude /
   * GPT / Gemini / Llama / etc. via une API OpenAI-compatible.
   */
  OPENROUTER_API_KEY: "OPENROUTER_API_KEY",
  /**
   * Identifiant du modèle OpenRouter à utiliser, ex.
   * `anthropic/claude-sonnet-4`, `openai/gpt-4.1`, `google/gemini-2.0-flash-exp`.
   * Si non défini, fallback sur `DEFAULT_LLM_MODEL` (cf. lib/schemas/integrations.ts).
   */
  LLM_MODEL: "LLM_MODEL",
  /**
   * Clé API OpenAI **directe** (sk-…). Utilisée pour la transcription
   * audio Whisper, qu'OpenRouter ne propose pas. Distincte de la clé
   * OpenRouter qui sert au LLM d'extraction.
   */
  OPENAI_API_KEY: "OPENAI_API_KEY",
  /**
   * ID du dossier Google Drive surveillé pour ingestion automatique
   * des transcripts de meeting. Le cron (cf. /api/cron/ingest-drive-transcripts)
   * liste ce dossier et ses sous-dossiers directs toutes les 15 min et
   * ingère les nouveaux fichiers (Google Docs ou texte) → meeting +
   * extraction LLM auto. À pointer sur « Google Meet », pas sur
   * « Meet Recordings » : depuis septembre 2026 Meet ouvre un sous-dossier
   * par réunion à côté de ce dernier (cf. lib/meetings/drive-folder-walk.ts).
   */
  MEETINGS_DRIVE_FOLDER_ID: "MEETINGS_DRIVE_FOLDER_ID",
  /**
   * Nom du label Gmail qui sert de file d'attente aux transcripts reçus
   * par mail (défaut proposé : `Paradeos/Réunions`). Le cron (cf.
   * /api/cron/ingest-email-transcripts) lit les messages portant ce
   * label, crée la réunion depuis la PJ (texte, PDF, audio) ou le corps
   * du mail, lance l'extraction LLM, puis retire le label. Sans cette
   * valeur, l'ingestion par mail est désactivée.
   */
  MEETINGS_EMAIL_LABEL: "MEETINGS_EMAIL_LABEL",
  /**
   * Adresse dédiée aux réunions (alias ou groupe Google qui retombe
   * dans la boîte du compte connecté, ex. `reunions@bobl.fr`). Quand
   * elle est posée, le pipeline lit aussi les mails adressés là sans
   * dépendre d'un filtre Gmail : le label n'est plus qu'une file de
   * secours et la trace de ce qui a été traité.
   */
  MEETINGS_EMAIL_ADDRESS: "MEETINGS_EMAIL_ADDRESS",
  /**
   * Kill switch coût : si "false", l'extraction LLM des emails est
   * désactivée (le sync continue mais ne traite pas les pending).
   * Default : enabled. À mettre à "false" si le coût LLM explose.
   */
  GMAIL_EXTRACTION_ENABLED: "GMAIL_EXTRACTION_ENABLED",
  /**
   * ID du dossier Drive racine où l'agent classe les factures fournisseurs.
   * Sous ce dossier, l'agent crée la hiérarchie <year>/<supplier>/.
   * Sans cette valeur, le classement est désactivé.
   */
  INVOICE_FILING_ROOT_FOLDER_ID: "INVOICE_FILING_ROOT_FOLDER_ID",
  /**
   * Kill switch : si "false", on n'auto-file plus les factures détectées
   * (les rows pending restent en attente). Default : enabled.
   */
  INVOICE_FILING_ENABLED: "INVOICE_FILING_ENABLED",
  /**
   * Interrupteur de l'attachement automatique des justificatifs chez
   * Dougs. Si absent ou "false", le rapprochement calcule et propose
   * mais n'envoie rien : chaque pièce part sur un clic. À passer à
   * "true" une fois le premier attachement vérifié à la main.
   */
  PURCHASE_AUTO_ATTACH_ENABLED: "PURCHASE_AUTO_ATTACH_ENABLED",
  /**
   * Coupe-circuit de l'envoi **groupé** des factures coworking, déclenché depuis
   * la page Coworking. Absent ou "false" : le bouton reste fermé.
   *
   * L'envoi n'est plus porté par le cron — l'API Dougs s'authentifie par un
   * cookie de session rafraîchi par l'extension Chrome, donc un envoi nocturne
   * sans personne devant la machine était un pari. La génération, elle, reste
   * automatique : elle ne touche pas à Dougs.
   *
   * Double verrou volontaire : ce réglage ne suffit pas, il faut aussi
   * `coworking_contracts.auto_send` sur chaque contrat. Un seul interrupteur
   * global ferait partir d'un coup toutes les factures de tous les contrats.
   */
  COWORKING_AUTOSEND_ENABLED: "COWORKING_AUTOSEND_ENABLED",
  /**
   * UUID du logo Dougs à imprimer sur les documents de chaque marque.
   *
   * En base plutôt qu'en dur : un logo est un réglage de marque, pas du code.
   * Si la clé est absente, on retombe sur l'UUID épinglé dans
   * `lib/billing/brand-templates.ts`, et en dernier recours sur le logo par
   * défaut de la société — qui est **global**, donc à ne pas laisser décider.
   */
  BRAND_LOGO_COWORKING: "BRAND_LOGO_COWORKING",
  BRAND_LOGO_AUTOMATO: "BRAND_LOGO_AUTOMATO",
  BRAND_LOGO_PARADE: "BRAND_LOGO_PARADE",
  /**
   * Dossier Drive où atterrissent les PDF des factures de **vente**
   * (`Parade/Admin/Comptabilité/Factures Ventes`). Distinct de
   * `INVOICE_FILING_ROOT_FOLDER_ID`, qui range les factures d'**achat** par
   * année et par fournisseur : ce sont deux arborescences et deux logiques.
   *
   * Absent = pas de classement, et l'envoi au client n'en est pas affecté.
   */
  SALES_INVOICE_DRIVE_FOLDER_ID: "SALES_INVOICE_DRIVE_FOLDER_ID",
  /**
   * Agent candidatures : réponse automatique aux mails de candidature
   * (spontanée, stage, alternance : « pas de poste ouvert ») et aux offres
   * de prestation (freelance, renfort, sous-traitance : « pas de renfort
   * externe »), puis libellé Paradeos/Candidature et archivage du fil.
   * Absent ou "true" : actif ; "false" : les mails repérés restent en
   * attente, rien ne part. Un LLM confirme chaque mail et choisit le
   * gabarit avant l'envoi, et un fil ne reçoit jamais deux réponses.
   */
  CANDIDATURE_AUTOREPLY_ENABLED: "CANDIDATURE_AUTOREPLY_ENABLED",
  /**
   * Expéditeur de la réponse (`Nom <adresse>`). Doit être une adresse
   * « envoyer en tant que » du compte Gmail connecté, sinon Gmail la
   * remplace par l'adresse principale. Défaut : l'alias Automato (cf.
   * `lib/gmail/candidature-reply.ts`).
   */
  CANDIDATURE_REPLY_FROM: "CANDIDATURE_REPLY_FROM",
  /**
   * Corps de la réponse aux candidatures, texte brut ; `{prenom}` est
   * remplacé par le prénom du candidat. Défaut dans
   * `lib/gmail/candidature-reply.ts`.
   */
  CANDIDATURE_REPLY_BODY: "CANDIDATURE_REPLY_BODY",
  /**
   * Corps de la réponse aux offres de prestation (freelance, renfort,
   * sous-traitance), même mécanique que `CANDIDATURE_REPLY_BODY`, même
   * expéditeur. Défaut dans `lib/gmail/candidature-reply.ts`.
   */
  CANDIDATURE_PRESTATAIRE_REPLY_BODY: "CANDIDATURE_PRESTATAIRE_REPLY_BODY",
  /**
   * Clôture automatique des tâches : quand un mail ou une réunion donne
   * une tâche ouverte pour faite **à coup sûr**, la tâche passe en `done`
   * sans clic (annulable depuis l'historique /inbox). Absent ou "false" :
   * chaque clôture est proposée dans /inbox. Les détections seulement
   * probables, et les tâches déjà soumises une fois à l'humain, restent
   * des propositions quoi qu'il arrive.
   */
  TASK_AUTOCOMPLETE_ENABLED: "TASK_AUTOCOMPLETE_ENABLED",
  /**
   * Rendez-vous du calendrier → temps réalisé sans clic (cf.
   * lib/time/calendar-attach.ts) : quand un rendez-vous passé est rattaché à
   * un projet avec assez d'indices et que l'utilisateur y a pris part, un
   * créneau réalisé est posé à la relève suivante. Absent ou "true" : actif ;
   * "false" : les rendez-vous reconnus restent à imputer d'un clic dans /temps.
   */
  CALENDAR_AUTO_TIME_ENABLED: "CALENDAR_AUTO_TIME_ENABLED",
  /**
   * Jours de conservation du détail (titre, adresse) des segments de l'app
   * Mac après validation (cf. lib/desktop/retention.ts). Absent : 7.
   */
  DESKTOP_RETENTION_DAYS: "DESKTOP_RETENTION_DAYS",
  /**
   * Archivage Gmail des fils dont toutes les tâches liées sont terminées
   * (cf. lib/gmail/auto-archive.ts). Absent ou "true" : actif ; "false" :
   * coupé. Le fil est retiré de la boîte de réception, jamais supprimé.
   */
  GMAIL_ARCHIVE_DONE_TASKS: "GMAIL_ARCHIVE_DONE_TASKS",
  /**
   * Archivage Gmail des fils venant uniquement d'expéditeurs machines
   * (reçus, alertes, notifications) dont le dernier message a plus de N
   * jours : "off" (défaut), "3", "7" ou "14".
   */
  GMAIL_ARCHIVE_AUTOMATED_DAYS: "GMAIL_ARCHIVE_AUTOMATED_DAYS",
  /**
   * Archivage Gmail des fils dont le dernier message est une réponse de
   * l'utilisateur, plus vieille que N jours : "off", "1" (défaut si absent),
   * "3" ou "7". La réponse de l'autre remet le fil en boîte.
   */
  GMAIL_ARCHIVE_REPLIED_DAYS: "GMAIL_ARCHIVE_REPLIED_DAYS",
  /**
   * Jeton GitHub (fine-grained PAT) qui lit les issues des dépôts rattachés
   * aux projets (`project_repos`). Portée minimale : « Issues : lecture »
   * sur les dépôts concernés. Sans lui, la fiche projet n'affiche pas les
   * issues des dépôts privés.
   */
  GITHUB_TOKEN: "GITHUB_TOKEN",
  /**
   * Seuil de confiance (0 à 1, texte) au-dessus duquel une suggestion de
   * rapprochement dev (tâche ↔ item de feuille de route, tâche ↔ commit)
   * est confirmée par la synchro sans clic. Absent = 0.9 ; "off" = tout
   * reste à valider à la main.
   */
  DEV_AUTO_CONFIRM_MIN: "DEV_AUTO_CONFIRM_MIN",
  /**
   * Mode démo global : si "true", l'UI affiche des alias déterministes pour
   * les noms d'entreprises, contacts, projets, et applique un facteur (~×1)
   * aux montants. Les données en base restent intactes. Les exports
   * (PDF, CSV, Dougs) ne sont PAS anonymisés.
   */
  DEMO_MODE: "DEMO_MODE",
} as const;

export type SettingKey = (typeof SETTING_KEYS)[keyof typeof SETTING_KEYS];

/**
 * Lit un réglage. Utilise les credentials serveur (`db()`), donc passe
 * par les RLS si la session est non-admin → renverra `null` pour ces
 * appels. Les jobs serveurs (cron, route handlers) doivent être admin
 * ou utiliser une connexion service-role dédiée.
 *
 * Fallback sur `process.env[key]` si rien en base, pour cohabiter avec
 * une config injectée par Vercel.
 */
export async function getSetting(key: SettingKey): Promise<string | null> {
  const conn = await db();
  const [row] = await conn
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, key))
    .limit(1);
  if (row?.value && row.value.length > 0) return row.value;
  const fromEnv = process.env[key];
  return fromEnv && fromEnv.length > 0 ? fromEnv : null;
}

/**
 * Upsert d'un réglage. Doit être appelé après `requireAdmin`.
 * Une `value` vide ou `null` supprime l'entrée (retombe sur env vars).
 */
export async function setSetting(
  key: SettingKey,
  value: string | null,
  updatedBy: string,
): Promise<void> {
  const conn = await db();
  if (!value || value.trim() === "") {
    await conn.delete(appSettings).where(eq(appSettings.key, key));
    return;
  }
  await conn
    .insert(appSettings)
    .values({ key, value: value.trim(), updatedBy })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { value: value.trim(), updatedBy, updatedAt: new Date() },
    });
}

/** Renvoie un statut "défini / non défini" sans révéler la valeur. */
export async function getSettingStatus(
  key: SettingKey,
): Promise<{ set: boolean; source: "db" | "env" | null; preview: string | null }> {
  const conn = await db();
  const [row] = await conn
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, key))
    .limit(1);
  if (row?.value) return { set: true, source: "db", preview: maskKey(row.value) };
  const env = process.env[key];
  if (env && env.length > 0) return { set: true, source: "env", preview: maskKey(env) };
  return { set: false, source: null, preview: null };
}

function maskKey(s: string): string {
  if (s.length <= 8) return "•".repeat(s.length);
  return `${s.slice(0, 3)}…${s.slice(-4)}`;
}

/** Créneaux posés sans clic depuis les rendez-vous reconnus : actif sauf réglage "false". */
export async function isCalendarAutoTimeEnabled(): Promise<boolean> {
  return (await getSetting(SETTING_KEYS.CALENDAR_AUTO_TIME_ENABLED)) !== "false";
}
