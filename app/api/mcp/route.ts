/**
 * Endpoint HTTP MCP — JSON-RPC 2.0 over POST. Implémentation pragmatique
 * (pas le full Streamable HTTP transport, mais suffisant pour les
 * tools/list, tools/call, resources/* et prompts/*) que la majorité
 * des clients comprennent.
 *
 * Auth (cf. `lib/oauth/resource-server.ts`) : soit un token personnel
 * `paradeos_pat_…`, soit un access token OAuth `paradeos_oat_…`. Le
 * `userId` du token devient le contexte d'exécution des handlers.
 *
 * Ce fichier joue le rôle de *resource server* OAuth 2.1 : sur 401 il
 * publie un `WWW-Authenticate` pointant vers les métadonnées, ce qui
 * permet à un client de se connecter en ne connaissant que l'URL.
 */

import { type NextRequest, NextResponse } from "next/server";
import { type ZodTypeAny, z } from "zod";
import { getAppUrl } from "@/lib/app-url";
import { getUserRole } from "@/lib/auth/admin";
import { toMcpInputSchema } from "@/lib/mcp/json-schema";
import { CORS_HEADERS, corsPreflight } from "@/lib/oauth/http";
import {
  type McpAuth,
  type McpAuthFailure,
  requireScope,
  resolveMcpAuth,
  wwwAuthenticate,
} from "@/lib/oauth/resource-server";
import {
  sendDueCoworkingInvoicesMcp,
  sendDueCoworkingInvoicesMcpSchema,
} from "./_coworking-handlers";
import {
  pushCoworkingInvoiceMcp,
  pushCoworkingInvoiceMcpSchema,
  pushProjectMilestoneInvoice,
  pushProjectMilestoneInvoiceSchema,
  pushProjectQuote,
  pushProjectQuoteSchema,
  sendDocumentMcp,
  sendDocumentMcpSchema,
  updateDougsInvoiceDraft,
  updateDougsInvoiceDraftSchema,
} from "./_dougs-handlers";

import {
  addNote,
  addNoteSchema,
  addProjectMilestone,
  addProjectMilestoneSchema,
  completeTask,
  completeTaskSchema,
  createContact,
  createContactSchema,
  createCoworkingContract,
  createCoworkingContractSchema,
  createCoworkingInvoice,
  createCoworkingInvoiceSchema,
  createEntity,
  createEntitySchema,
  createMeeting,
  createMeetingSchema,
  createProject,
  createProjectSchema,
  createTask,
  createTaskSchema,
  deleteContact,
  deleteContactSchema,
  deleteEntity,
  deleteEntitySchema,
  deleteNote,
  deleteNoteSchema,
  deleteProjectMilestone,
  deleteProjectMilestoneSchema,
  generateNextCoworkingInvoice,
  generateNextCoworkingInvoiceSchema,
  getCoworkingContract,
  getCoworkingContractSchema,
  getEmailThread,
  getEmailThreadSchema,
  getMeeting,
  getMeetingSchema,
  getMeetingTranscript,
  getMeetingTranscriptSchema,
  getNote,
  getNoteSchema,
  getProject,
  getProjectSchema,
  getPromptMessages,
  linkRepo,
  linkRepoSchema,
  listClaudeActivity,
  listClaudeActivitySchema,
  listContacts,
  listContactsSchema,
  listCoworkingContracts,
  listCoworkingContractsSchema,
  listCoworkingInvoices,
  listCoworkingInvoicesSchema,
  listEmails,
  listEmailsSchema,
  listEntities,
  listEntitiesSchema,
  listMeetings,
  listMeetingsSchema,
  listMyTasks,
  listMyTime,
  listMyTimeSchema,
  listNotes,
  listNotesSchema,
  listProjectInvoices,
  listProjectInvoicesSchema,
  listProjects,
  listProjectsSchema,
  listTasks,
  listTasksSchema,
  logTime,
  logTimeSchema,
  PROMPTS,
  RESOURCE_TEMPLATES,
  readResource,
  repoContext,
  repoContextSchema,
  reportCommits,
  reportCommitsSchema,
  reportTaskProgress,
  reportTaskProgressSchema,
  resolveRepo,
  resolveRepoSchema,
  searchAll,
  searchAllSchema,
  setMeetingTranscript,
  setMeetingTranscriptSchema,
  trackClaudeTime,
  trackClaudeTimeSchema,
  updateClaudeActivity,
  updateClaudeActivitySchema,
  updateContact,
  updateContactSchema,
  updateCoworkingContract,
  updateCoworkingContractSchema,
  updateCoworkingInvoice,
  updateCoworkingInvoiceSchema,
  updateEntity,
  updateEntitySchema,
  updateMeeting,
  updateMeetingSchema,
  updateNote,
  updateNoteSchema,
  updateProject,
  updateProjectMilestone,
  updateProjectMilestoneSchema,
  updateProjectSchema,
  updateTimeEntries,
  updateTimeEntriesSchema,
} from "./_handlers";
import { extractMeetingMcp, extractMeetingMcpSchema } from "./_meeting-handlers";
import {
  auditProjectMilestones,
  auditProjectMilestonesSchema,
  mergeProjectMilestones,
  mergeProjectMilestonesSchema,
} from "./_milestone-dougs-handlers";

export const runtime = "nodejs";
/**
 * L'extraction d'une réunion tient sous un budget LLM de 4 min
 * (`LLM_BUDGET_MS.meetingExtraction`) : la route doit lui laisser la
 * place, sinon la plateforme coupe avant qu'on rende un message lisible.
 * Les autres tools restent très en-dessous — c'est un plafond, pas un coût.
 */
export const maxDuration = 300;

/**
 * Versions du protocole MCP qu'on sait servir. L'ordre importe : la
 * dernière est celle qu'on propose quand le client en demande une
 * inconnue.
 */
const SUPPORTED_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18"];
const LATEST_PROTOCOL_VERSION = "2025-06-18";

type JsonRpcRequest = {
  jsonrpc: "2.0";
  id?: number | string | null;
  method: string;
  params?: Record<string, unknown>;
};

function rpcResult(id: number | string | null | undefined, result: unknown) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

/** Toute réponse porte les en-têtes CORS : les clients web en ont besoin. */
function rpcJson(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
  const headers = new Headers(init?.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
  return NextResponse.json(body, { status: init?.status ?? 200, headers });
}

function rpcError(
  id: number | string | null | undefined,
  code: number,
  message: string,
  data?: unknown,
) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message, data } };
}

const TOOL_REGISTRY: Record<
  string,
  {
    description: string;
    schema: ZodTypeAny;
    /**
     * Tool qui modifie des données. Exige le scope `mcp:write` — un
     * connecteur autorisé en lecture seule voit ces tools mais reçoit un
     * 403 s'il tente de les appeler.
     */
    write?: boolean;
    handler: (args: unknown, ctx: { userId: string; source: "token" }) => Promise<unknown>;
  }
> = {
  list_projects: {
    description: "Liste les projets Paradeos avec filtres.",
    schema: listProjectsSchema,
    handler: (a) => listProjects(a as never),
  },
  get_project: {
    description: "Détail complet d'un projet (par id ou nom).",
    schema: getProjectSchema,
    handler: (a) => getProject(a as never),
  },
  list_project_invoices: {
    description:
      "Historique de facturation d'un projet : devis (kind=quote), jalons (kind=milestone), factures libres (kind=one_off), avoirs (kind=credit_note). Filtres : kind, status (draft/sent/accepted/refused/paid). Inclut le snapshot Dougs (ID, référence, statut, totaux). Projet par `projectId` ou `projectName` (fuzzy).",
    schema: listProjectInvoicesSchema,
    handler: (a) => listProjectInvoices(a as never),
  },
  add_project_milestone: {
    write: true,
    description:
      "Ajoute un jalon de facturation (brouillon) à un projet. Args : projectId ou projectName, type acompte|intermediaire|solde, percent? (du devis Dougs, sinon montant du projet, sinon budget) ou amountHt? (€ HT, prioritaire), label? (défaut « Acompte 40 % »…), vatRate? (défaut 0.2), dueDate? YYYY-MM-DD, notes?. Ne crée rien dans Dougs : enchaîne avec `push_project_milestone_invoice`.",
    schema: addProjectMilestoneSchema,
    handler: (a, ctx) => addProjectMilestone(a as never, ctx as never),
  },
  update_project_milestone: {
    write: true,
    description:
      "Modifie un jalon de facturation (patch partiel). Args : id (cf. `list_project_invoices` kind=milestone), type?, label?, percent? (recalcule le montant ; null = montant libre), amountHt?, vatRate?, dueDate? (null efface), notes? (null efface). projectId? (déplace le jalon vers un autre projet, permis même émis ou payé : Dougs n'est pas touché). Jalon émis ou payé : seuls dueDate, notes et projectId changent. Si un brouillon Dougs existe, il n'est pas mis à jour (la réponse le signale).",
    schema: updateProjectMilestoneSchema,
    handler: (a) => updateProjectMilestone(a as never),
  },
  delete_project_milestone: {
    write: true,
    description:
      "Supprime un jalon de facturation en brouillon. DEUX ÉTAPES. 1) Sans confirm : aperçu (montant, brouillon Dougs éventuel), rien n'est supprimé. 2) Montre-le à l'utilisateur et, sur son accord explicite, rappelle avec confirm=true. Refusé pour un jalon émis ou payé (il faut un avoir). Args : id, confirm?.",
    schema: deleteProjectMilestoneSchema,
    handler: (a) => deleteProjectMilestone(a as never),
  },
  merge_project_milestones: {
    write: true,
    description:
      "Fusionne deux jalons d'un même projet qui désignent la même facture Dougs (doublon né d'un brouillon finalisé dans Dougs). Le jalon gardé reprend l'id Dougs, la référence, le statut et le paiement du jalon supprimé, mais garde son libellé, son type et son pourcentage ; les avoirs liés suivent. DEUX ÉTAPES : sans confirm, aperçu ; sur accord explicite de l'utilisateur, confirm=true. Garde-fous : même projet, même référence Dougs (un jalon gardé sans référence est admis si son id Dougs est introuvable dans Dougs), le jalon supprimé pointe vers une facture émise réelle et l'id abandonné par le jalon gardé n'en désigne aucune. Args : keepId, removeId, confirm?. `audit_project_milestones` liste les candidats.",
    schema: mergeProjectMilestonesSchema,
    handler: (a, ctx) => mergeProjectMilestones(a as never, ctx),
  },
  audit_project_milestones: {
    description:
      "Contrôle les jalons de facturation face à Dougs : `unknownDougsId` = jalons émis ou payés dont l'id Dougs ne désigne aucune facture émise (brouillon finalisé, facture supprimée), `sharedReference` = références Dougs portées par plusieurs jalons. Args : projectId? (défaut : tous les projets).",
    schema: auditProjectMilestonesSchema,
    handler: (a, ctx) => auditProjectMilestones(a as never, ctx),
  },
  list_tasks: {
    description: "Liste les tâches avec filtres.",
    schema: listTasksSchema,
    handler: (a) => listTasks(a as never),
  },
  list_my_tasks: {
    description: "Mes tâches assignées encore ouvertes.",
    schema: z.object({}),
    handler: (_a, ctx) => listMyTasks({}, ctx as never),
  },
  list_meetings: {
    description: "Liste les meetings.",
    schema: listMeetingsSchema,
    handler: (a) => listMeetings(a as never),
  },
  get_meeting: {
    description:
      "Détail complet d'un meeting : transcript intégral, résumé markdown, statut de transcription, participants et propositions LLM. Pour ne récupérer que le transcript (sans propositions), préférer `get_meeting_transcript`.",
    schema: getMeetingSchema,
    handler: (a) => getMeeting(a as never),
  },
  get_meeting_transcript: {
    description:
      "Transcript brut d'un meeting (texte intégral) + métadonnées de transcription (status, provider, audio). Réponse compacte sans les propositions LLM.",
    schema: getMeetingTranscriptSchema,
    handler: (a) => getMeetingTranscript(a as never),
  },
  create_meeting: {
    write: true,
    description:
      "Crée une réunion depuis un transcript texte (équivalent de /meetings/nouveau → « Coller le texte »). Args : title, transcript (≥20 car.), occurredAt? (YYYY-MM-DD ou ISO), sourceLabel?, projectId?, participants? [{userId|contactId|displayName, role?}]. Ne génère ni résumé ni propositions : enchaîne avec `extract_meeting`.",
    schema: createMeetingSchema,
    handler: (a, ctx) => createMeeting(a as never, ctx as never),
  },
  set_meeting_transcript: {
    write: true,
    description:
      "Pose ou complète le transcript d'une réunion existante. Args : id, transcript, mode? replace|append (défaut replace), confirmed? (obligatoire pour écraser un transcript non vide).",
    schema: setMeetingTranscriptSchema,
    handler: (a) => setMeetingTranscript(a as never),
  },
  update_meeting: {
    write: true,
    description:
      "Modifie une réunion (patch partiel, seuls les champs fournis changent). Args : id, title?, occurredAt? (YYYY-MM-DD ou ISO), sourceLabel? (null efface), projectId? (null détache), summary? (markdown, null efface), addParticipants? [{userId|contactId|displayName, role?}], removeParticipantIds? (ids de `get_meeting` → participants[].id). Le transcript passe par `set_meeting_transcript`.",
    schema: updateMeetingSchema,
    handler: (a, ctx) => updateMeeting(a as never, ctx as never),
  },
  extract_meeting: {
    write: true,
    description:
      "Lance l'extraction LLM sur le transcript d'une réunion : résumé markdown + propositions (tâches, contacts, entités, projets) à valider dans Paradeos. Long (jusqu'à ~4 min). `confirmed: true` requis si la réunion a déjà été extraite — la ré-extraction efface les propositions déjà décidées.",
    schema: extractMeetingMcpSchema,
    handler: (a) => extractMeetingMcp(a as never),
  },
  list_my_time: {
    description: "Mon temps passé sur une période.",
    schema: listMyTimeSchema,
    handler: (a, ctx) => listMyTime(a as never, ctx as never),
  },
  list_contacts: {
    description: "Liste les contacts CRM.",
    schema: listContactsSchema,
    handler: (a) => listContacts(a as never),
  },
  update_contact: {
    write: true,
    description: "Met à jour un contact (champs fournis seulement). `id` requis.",
    schema: updateContactSchema,
    handler: (a) => updateContact(a as never),
  },
  create_contact: {
    write: true,
    description: "Crée un contact CRM. Propriétaire = l'utilisateur courant.",
    schema: createContactSchema,
    handler: (a, ctx) => createContact(a as never, ctx as never),
  },
  delete_contact: {
    write: true,
    description:
      "Supprime définitivement un contact CRM. DEUX ÉTAPES. 1) Sans confirm : renvoie l'impact (projets et contrats coworking qui perdent ce contact, participations aux réunions, notes orphelines), rien n'est supprimé. " +
      "2) Montre-le à l'utilisateur et, sur son accord explicite, rappelle avec confirm=true. Irréversible. Args: id, confirm (optionnel).",
    schema: deleteContactSchema,
    handler: (a) => deleteContact(a as never),
  },
  list_entities: {
    description: "Liste les entités CRM.",
    schema: listEntitiesSchema,
    handler: (a) => listEntities(a as never),
  },
  update_entity: {
    write: true,
    description: "Met à jour une entité (champs fournis seulement). `id` requis.",
    schema: updateEntitySchema,
    handler: (a) => updateEntity(a as never),
  },
  create_entity: {
    write: true,
    description: "Crée une entité CRM (société). Propriétaire = l'utilisateur courant.",
    schema: createEntitySchema,
    handler: (a, ctx) => createEntity(a as never, ctx as never),
  },
  delete_entity: {
    write: true,
    description:
      "Supprime définitivement une entité CRM (société). DEUX ÉTAPES. 1) Sans confirm : renvoie l'impact (contacts, projets et contrats coworking qui perdent le lien, notes orphelines), rien n'est supprimé. " +
      "2) Montre-le à l'utilisateur et, sur son accord explicite, rappelle avec confirm=true. Irréversible. Args: id, confirm (optionnel).",
    schema: deleteEntitySchema,
    handler: (a) => deleteEntity(a as never),
  },
  create_task: {
    write: true,
    description: "Crée une tâche.",
    schema: createTaskSchema,
    handler: (a, ctx) => createTask(a as never, ctx as never),
  },
  create_project: {
    write: true,
    description:
      "Crée un projet / opportunité. ⚠️ GARDE-FOU : `confirmed: true` REQUIS. Demande TOUJOURS confirmation à l'utilisateur avec tous les champs (name, kind, status, entityId, valueAmount…) avant d'invoquer ce tool. Pour les opportunités commerciales : kind='client' + status not_started/to_follow_up/awaiting_response.",
    schema: createProjectSchema,
    handler: (a, ctx) => createProject(a as never, ctx as never),
  },
  update_project: {
    write: true,
    description:
      "Met à jour un projet (champs fournis). `id` requis. Pour les transitions de statut sensibles (won/lost/archived), `confirmed: true` requis — demande confirmation au user.",
    schema: updateProjectSchema,
    handler: (a) => updateProject(a as never),
  },
  complete_task: {
    write: true,
    description: "Marque une tâche comme terminée.",
    schema: completeTaskSchema,
    handler: (a) => completeTask(a as never),
  },
  log_time: {
    write: true,
    description: "Enregistre un créneau de temps.",
    schema: logTimeSchema,
    handler: (a, ctx) => logTime(a as never, ctx as never),
  },
  update_time_entries: {
    write: true,
    description:
      "Modifie un lot de créneaux de temps (jusqu'à 200) : un patch par `id` (ids issus de list_my_time), seuls les champs fournis changent, `null` vide projectId/taskId/contactId/title/description. Tout ou rien ; seuls mes créneaux, les autres reviennent dans `notFound`.",
    schema: updateTimeEntriesSchema,
    handler: (a, ctx) => updateTimeEntries(a as never, ctx as never),
  },
  resolve_repo: {
    description:
      "Remote git (SSH ou HTTPS) → projet Parade OS rattaché, sinon jusqu'à 3 projets candidats par affinité de nom. Utilisé par le mod Claude Code de suivi du temps.",
    schema: resolveRepoSchema,
    handler: (a) => resolveRepo(a as never),
  },
  link_repo: {
    write: true,
    description:
      "Rattache un remote git à un projet (`projectId` ou `projectName` sans ambiguïté). Un dépôt n'appartient qu'à un projet : le lien précédent est remplacé.",
    schema: linkRepoSchema,
    handler: (a, ctx) => linkRepo(a as never, ctx as never),
  },
  list_claude_activity: {
    description:
      "Blocs d'activité Claude Code à imputer (séances fusionnées, par projet ou dépôt) pour un jour (Europe/Paris, défaut aujourd'hui) ou une période. Sert à consolider sa journée : chaque bloc devient un créneau via log_time + claudeSegmentIds.",
    schema: listClaudeActivitySchema,
    handler: (a, ctx) => listClaudeActivity(a as never, ctx as never),
  },
  update_claude_activity: {
    write: true,
    description:
      "Corrige un lot de segments d'activité Claude Code (jusqu'à 500, ids issus des `segmentIds` de list_claude_activity) : startAt, endAt, projectId (`null` détache). Tout ou rien ; seuls mes segments, les autres reviennent dans `notFound`. Un segment encore en cours est réécrit par le mod à son prochain envoi.",
    schema: updateClaudeActivitySchema,
    handler: (a, ctx) => updateClaudeActivity(a as never, ctx as never),
  },
  repo_context: {
    description:
      "Contexte Parade OS d'un dépôt (remote git) : projet rattaché, tâches ouvertes du projet, feuille de route (items et tâches liées), derniers commits connus. Injecté par le mod Claude Code dans le prompt système ; utile aussi pour savoir sur quoi on travaille.",
    schema: repoContextSchema,
    handler: (a) => repoContext(a as never),
  },
  report_task_progress: {
    write: true,
    description:
      "L'agent de code dit où en est une tâche Parade OS : `taskId`, `status` (todo, in_progress, awaiting_client, blocked, done) et `note` facultative (ce qui a été fait, ce qui bloque), gardée en note sur la tâche. À appeler quand on avance, livre ou bloque une tâche listée dans le contexte du dépôt.",
    schema: reportTaskProgressSchema,
    handler: (a, ctx) => reportTaskProgress(a as never, ctx as never),
  },
  report_commits: {
    write: true,
    description:
      "Le mod Claude Code pousse les commits faits en session (remote + liste sha/subject/body/author/committedAt). Idempotent par sha ; Parade OS les rapproche ensuite des tâches.",
    schema: reportCommitsSchema,
    handler: (a) => reportCommits(a as never),
  },
  track_claude_time: {
    write: true,
    description:
      "Upsert d'un segment d'activité Claude Code dans `claude_code_activity`, identifié par `sourceRef`. Signal d'imputation (jamais un créneau réalisé) : réécrit start/end/projet si le ref existe déjà.",
    schema: trackClaudeTimeSchema,
    handler: (a, ctx) => trackClaudeTime(a as never, ctx as never),
  },
  add_note: {
    write: true,
    description: "Ajoute une note polymorphique.",
    schema: addNoteSchema,
    handler: (a, ctx) => addNote(a as never, ctx as never),
  },
  list_notes: {
    description:
      "Liste les notes polymorphes (memo/call/meeting/message) avec filtres : subjectType+subjectId (notes d'un projet/contact/entité/opportunité/tâche), kind, authorId, mine=true (mes notes), search (titre+contenu), since/until (ISO). Tri occurredAt desc.",
    schema: listNotesSchema,
    handler: (a, ctx) => listNotes(a as never, ctx as never),
  },
  get_note: {
    description: "Détail complet d'une note par id (contenu intégral + auteur + sujet).",
    schema: getNoteSchema,
    handler: (a) => getNote(a as never),
  },
  update_note: {
    write: true,
    description:
      "Modifie une note existante (patch partiel : title, content, kind, subjectType+subjectId pour la déplacer, occurredAt ISO). `title: null` efface le titre. Seul l'auteur de la note, ou un admin, peut la modifier. Renvoie la note mise à jour.",
    schema: updateNoteSchema,
    handler: (a, ctx) => updateNote(a as never, ctx as never),
  },
  delete_note: {
    write: true,
    description:
      "Supprime définitivement une note. DEUX ÉTAPES. 1) Sans confirm : renvoie l'aperçu (titre, extrait, sujet, nombre de pièces jointes), rien n'est supprimé. " +
      "2) Montre-le à l'utilisateur et, sur son accord explicite, rappelle avec confirm=true. Irréversible, pièces jointes comprises. Seul l'auteur, ou un admin. Args: id, confirm (optionnel).",
    schema: deleteNoteSchema,
    handler: (a, ctx) => deleteNote(a as never, ctx as never),
  },
  list_emails: {
    description:
      "Liste les threads Gmail liés à un sujet CRM. subjectType='project' (le plus fréquent) ou 'entity' utilise les tags Gmail dédiés ; 'contact' dérive au runtime via match d'adresse. Args : subjectType, subjectId, since? ISO, limit?. Scopé à la boîte du user courant.",
    schema: listEmailsSchema,
    handler: (a, ctx) => listEmails(a as never, ctx as never),
  },
  get_email_thread: {
    description:
      "Détail d'un thread email par id : messages (from/to/cc, bodyText, date, labels) + tags rattachés. Scopé à la boîte du user.",
    schema: getEmailThreadSchema,
    handler: (a, ctx) => getEmailThread(a as never, ctx as never),
  },
  search_all: {
    description: "Full-text search.",
    schema: searchAllSchema,
    handler: (a) => searchAll(a as never),
  },
  push_project_quote: {
    write: true,
    description:
      "Pousse un devis sur Dougs depuis un projet Paradeos, stocke le lien atomiquement. Args: projectId, subject?, thankYouNote?, lines[] {title, description?, unit?, quantity, unitAmount, vatRate?}. TVA défaut 0.2.",
    schema: pushProjectQuoteSchema,
    handler: (a, ctx) => pushProjectQuote(a as never, ctx as never),
  },
  push_project_milestone_invoice: {
    write: true,
    description:
      "Crée une facture Dougs depuis un jalon de projet (ou crée le jalon à la volée). Args: projectId, milestoneId? (sinon crée), type? acompte|intermediaire|solde, percent? 0-150, amountHt?, label?.",
    schema: pushProjectMilestoneInvoiceSchema,
    handler: (a, ctx) => pushProjectMilestoneInvoice(a as never, ctx as never),
  },
  send_document_to_client: {
    write: true,
    description:
      "Envoie un devis ou une facture au client (projet ou coworking) : finalise chez Dougs, puis expédie **le message que tu rédiges** (texte brut, pas de gabarit) avec le PDF en pièce jointe, et classe la facture dans le Drive comptable. " +
      "DEUX ÉTAPES OBLIGATOIRES. 1) Appelle sans confirm : un aperçu part à l'utilisateur, rien n'est émis. " +
      "2) Fais-lui valider le message, puis rappelle avec confirm=true et les MÊMES subject/body/cc. " +
      "Le serveur refuse tout envoi qui n'a pas été prévisualisé, et refuse aussi si le message ou les copies ont changé depuis l'aperçu. " +
      "N'utilise confirm=true que sur accord explicite de l'utilisateur : la finalisation d'une facture est irréversible et le mail part à un tiers. " +
      "Le destinataire principal est le contact du projet, ou celui du contrat pour une facture coworking (refusée si encaissée par G&O) ; `cc` ajoute des adresses en copie (10 max). " +
      "Args: invoiceId, subject, body, cc (optionnel), confirm (optionnel).",
    schema: sendDocumentMcpSchema,
    handler: (a, ctx) => sendDocumentMcp(a as never, ctx as never),
  },
  list_coworking_contracts: {
    description:
      "Liste les contrats coworking (filtres : status en_cours/termine, contactId). Point de départ pour générer les factures du mois.",
    schema: listCoworkingContractsSchema,
    handler: (a) => listCoworkingContracts(a as never),
  },
  get_coworking_contract: {
    description: "Détail d'un contrat coworking, avec ses factures.",
    schema: getCoworkingContractSchema,
    handler: (a) => getCoworkingContract(a as never),
  },
  create_coworking_contract: {
    write: true,
    description:
      "Crée un contrat coworking. `contactId` = occupant ; `billToEntityId` = entité facturée (B2B, optionnel — sinon B2C au nom du contact).",
    schema: createCoworkingContractSchema,
    handler: (a, ctx) => createCoworkingContract(a as never, ctx as never),
  },
  update_coworking_contract: {
    write: true,
    description: "Met à jour un contrat coworking (champs fournis seulement).",
    schema: updateCoworkingContractSchema,
    handler: (a) => updateCoworkingContract(a as never),
  },
  list_coworking_invoices: {
    description:
      "Liste les factures coworking (filtres : contractId, status a_facturer/envoyee/payee). `dougsInvoiceId` renseigné = déjà poussée sur Dougs.",
    schema: listCoworkingInvoicesSchema,
    handler: (a) => listCoworkingInvoices(a as never),
  },
  create_coworking_invoice: {
    write: true,
    description:
      "Crée une facture coworking sur une période libre. Postes et prix sont repris du contrat. Pour la facture suivante d'un contrat, préférer generate_next_coworking_invoice.",
    schema: createCoworkingInvoiceSchema,
    handler: (a, ctx) => createCoworkingInvoice(a as never, ctx as never),
  },
  update_coworking_invoice: {
    write: true,
    description: "Met à jour une facture coworking (statut, période, notes…).",
    schema: updateCoworkingInvoiceSchema,
    handler: (a) => updateCoworkingInvoice(a as never),
  },
  generate_next_coworking_invoice: {
    write: true,
    description:
      "Génère la facture suivante d'un contrat dans Parade OS (statut a_facturer), sans rien envoyer à Dougs. Période = lendemain de la dernière facture (ou début du contrat) + 1 ou 3 mois selon la fréquence. Enchaîner avec push_coworking_invoice pour créer le brouillon Dougs.",
    schema: generateNextCoworkingInvoiceSchema,
    handler: (a, ctx) => generateNextCoworkingInvoice(a as never, ctx as never),
  },
  send_due_coworking_invoices: {
    write: true,
    description:
      "Envoie les factures coworking dues, comme le bouton de la page Coworking : brouillon Dougs, finalisation, mail coworking avec le PDF au coworker, classement Drive. " +
      "Seuls partent les contrats avec l'envoi auto coché, hors G&O, si le réglage global est actif. " +
      "DEUX ÉTAPES. 1) Appelle sans confirm : renvoie la liste de ce qui partirait, rien n'est émis. " +
      "2) Montre-la à l'utilisateur et, sur son accord explicite, rappelle avec confirm=true et les invoiceIds relus. " +
      "Irréversible : une facture finalisée ne s'annule que par un avoir. Args: invoiceIds (optionnel), confirm (optionnel).",
    schema: sendDueCoworkingInvoicesMcpSchema,
    handler: (a, ctx) => sendDueCoworkingInvoicesMcp(a as never, ctx as never),
  },
  push_coworking_invoice: {
    write: true,
    description:
      "Pousse une facture coworking existante sur Dougs (brouillon). Args: coworkingInvoiceId.",
    schema: pushCoworkingInvoiceMcpSchema,
    handler: (a, ctx) => pushCoworkingInvoiceMcp(a as never, ctx as never),
  },
  update_dougs_invoice_draft: {
    write: true,
    description:
      "Modifie un brouillon de facture déjà poussé sur Dougs : lignes (remplacées), objet, mentions (invoicerOthers, thankYouNote, footerOthers, paymentTerms, dueDateOption) et champs client. " +
      "Refuse tout document finalisé : une facture émise se corrige par un avoir. Args: invoiceId (Parade OS) ou dougsDraftId, puis les champs à changer.",
    schema: updateDougsInvoiceDraftSchema,
    handler: (a, ctx) => updateDougsInvoiceDraft(a as never, ctx as never),
  },
};

/**
 * Réponse 401/403 normalisée. Le `WWW-Authenticate` est ce qui déclenche
 * la découverte OAuth côté client — sans lui, un client sans token
 * abandonne au lieu de lancer le flow d'autorisation.
 */
async function authErrorResponse(failure: McpAuthFailure) {
  const appUrl = await getAppUrl();
  return rpcJson(rpcError(null, -32001, failure.description), {
    status: failure.status,
    headers: { "WWW-Authenticate": wwwAuthenticate(appUrl, failure) },
  });
}

export async function POST(req: NextRequest) {
  const resolved = await resolveMcpAuth(req.headers.get("authorization"));
  if (!resolved.ok) return authErrorResponse(resolved.failure);
  const auth: McpAuth = resolved.auth;
  const ctx = { userId: auth.userId, source: "token" as const };

  let body: JsonRpcRequest;
  try {
    body = (await req.json()) as JsonRpcRequest;
  } catch {
    return rpcJson(rpcError(null, -32700, "Parse error"), { status: 400 });
  }
  if (body.jsonrpc !== "2.0" || !body.method) {
    return rpcJson(rpcError(body.id, -32600, "Invalid Request"), { status: 400 });
  }

  // Notification JSON-RPC (Request sans `id`, ex. `notifications/initialized`) :
  // aucune réponse n'est attendue. Le transport Streamable HTTP veut un
  // 202 Accepted sans corps — y répondre par une erreur casse les clients stricts.
  if (body.id === undefined) {
    return new NextResponse(null, { status: 202, headers: CORS_HEADERS });
  }

  try {
    switch (body.method) {
      case "initialize": {
        // On renvoie la version demandée si on la connaît, sinon la plus
        // récente qu'on supporte. Répondre en dur "2024-11-05" à un client
        // 2025-06-18 le fait basculer en mode dégradé sans raison.
        const requested = (body.params as { protocolVersion?: string } | undefined)
          ?.protocolVersion;
        const protocolVersion =
          requested && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
            ? requested
            : LATEST_PROTOCOL_VERSION;
        return rpcJson(
          rpcResult(body.id, {
            protocolVersion,
            capabilities: { tools: {}, resources: {}, prompts: {} },
            serverInfo: { name: "paradeos", version: "0.5.0" },
          }),
        );
      }

      // Keep-alive du protocole : réponse vide, mais son absence fait
      // considérer le serveur comme mort par certains clients.
      case "ping":
        return rpcJson(rpcResult(body.id, {}));

      case "tools/list":
        return rpcJson(
          rpcResult(body.id, {
            tools: Object.entries(TOOL_REGISTRY).map(([name, t]) => ({
              name,
              description: t.description,
              inputSchema: toMcpInputSchema(t.schema),
            })),
          }),
        );

      case "tools/call": {
        const { name, arguments: rawArgs } = (body.params ?? {}) as {
          name?: string;
          arguments?: unknown;
        };
        if (!name || !TOOL_REGISTRY[name]) {
          return rpcJson(rpcError(body.id, -32601, `Tool inconnu : ${name}`));
        }
        const tool = TOOL_REGISTRY[name];
        if (tool.write) {
          const denied = requireScope(auth, "mcp:write");
          if (denied) return authErrorResponse(denied);
          // Un compte `viewer` reste en lecture seule même avec un token
          // porteur du scope write (même règle que les Server Actions).
          if ((await getUserRole(auth.userId)) === "viewer") {
            return rpcJson(
              rpcError(body.id, -32000, "Compte en lecture seule : modification refusée."),
            );
          }
        }
        const parsed = tool.schema.parse(rawArgs ?? {});
        const result = await tool.handler(parsed, ctx);
        return rpcJson(
          rpcResult(body.id, {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          }),
        );
      }

      case "resources/list":
        return rpcJson(
          rpcResult(body.id, {
            resources: RESOURCE_TEMPLATES.map((t) => ({
              uri: t.uriTemplate.includes("{")
                ? (t.uriTemplate.split("{")[0] ?? t.uriTemplate)
                : t.uriTemplate,
              name: t.name,
              description: t.description,
              mimeType: t.mimeType,
            })),
          }),
        );

      case "resources/read": {
        const uri = (body.params as { uri?: string } | undefined)?.uri;
        if (!uri) return rpcJson(rpcError(body.id, -32602, "uri requis"));
        const data = await readResource(uri, ctx);
        return rpcJson(rpcResult(body.id, { contents: [{ uri, ...data }] }));
      }

      case "prompts/list":
        return rpcJson(rpcResult(body.id, { prompts: PROMPTS }));

      case "prompts/get": {
        const { name, arguments: args } = (body.params ?? {}) as {
          name?: string;
          arguments?: Record<string, string>;
        };
        if (!name) return rpcJson(rpcError(body.id, -32602, "name requis"));
        return rpcJson(rpcResult(body.id, getPromptMessages(name, args ?? {})));
      }

      default:
        return rpcJson(rpcError(body.id, -32601, `Méthode inconnue : ${body.method}`));
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "Erreur interne";
    console.error("[mcp http]", err);
    return rpcJson(rpcError(body.id, -32603, message));
  }
}

/**
 * Préflight CORS — indispensable pour les clients MCP qui appellent
 * depuis un navigateur (claude.ai).
 */
export function OPTIONS() {
  return corsPreflight();
}

/**
 * Le transport Streamable HTTP permet au client d'ouvrir un flux SSE en
 * GET. On ne le propose pas (tout tient en requête/réponse), et la spec
 * demande alors un 405 explicite — mieux vaut ça qu'un 404 que le client
 * interprète comme « mauvaise URL ».
 *
 * Sans token, on répond quand même 401 + `WWW-Authenticate` : plusieurs
 * clients sondent l'URL en GET avant tout et attendent d'y découvrir
 * comment s'authentifier.
 */
export async function GET(req: NextRequest) {
  const resolved = await resolveMcpAuth(req.headers.get("authorization"));
  if (!resolved.ok) return authErrorResponse(resolved.failure);
  return rpcJson(rpcError(null, -32000, "Flux SSE non supporté — utilise POST."), {
    status: 405,
    headers: { Allow: "POST, OPTIONS" },
  });
}

/** Terminaison de session Streamable HTTP : sans état côté serveur, rien à faire. */
export function DELETE() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}
