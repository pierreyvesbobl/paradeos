# Paradeos MCP server

Handlers du serveur MCP (Model Context Protocol) qui expose Paradeos
comme un set d'outils consommables par Claude.ai / Claude Desktop /
Claude Code / Cursor / tout client MCP. Le serveur lui-même est la route
HTTP `app/api/mcp/route.ts` : ce dossier n'a plus de point d'entrée
propre (l'ancien transport stdio a été retiré le 02/11/2026).

Deux modes de connexion, par ordre de préférence :

| Transport | Pour qui | Ce qu'il faut fournir |
| --- | --- | --- |
| **HTTP + OAuth** | tout le monde | l'URL, rien d'autre |
| HTTP + token | clients sans OAuth | l'URL + un token personnel |

## Setup — HTTP + OAuth (recommandé)

Colle `https://<paradeos-domain>/api/mcp` dans ton client. Il découvre
seul comment s'authentifier, ouvre une page Paradeos, tu cliques
« Autoriser », c'est fini. Aucun secret ne transite par un fichier de
config.

- **Claude.ai / Claude Desktop** — Réglages → Connecteurs → « Ajouter un
  connecteur personnalisé », colle l'URL, laisse les réglages avancés vides.
- **Claude Code** — `claude mcp add --transport http paradeos https://<domain>/api/mcp`
  puis `/mcp` pour lancer l'autorisation.
- **Cursor** — bouton « Installer dans Cursor » sur `/settings/integrations`.

Le bouton « Vérifier la configuration » de cette page teste que la
découverte est bien servie depuis l'adresse courante.

### Comment ça marche

Paradeos joue les deux rôles de la spec MCP : *authorization server* et
*resource server*, sur la même origine.

```
client                     Paradeos
  │  POST /api/mcp (sans token)
  │─────────────────────────────────▶
  │  401 + WWW-Authenticate: resource_metadata="…"
  │◀─────────────────────────────────
  │  GET /.well-known/oauth-protected-resource   (RFC 9728)
  │  GET /.well-known/oauth-authorization-server (RFC 8414)
  │  POST /api/oauth/register                    (RFC 7591, DCR)
  │  navigateur → /oauth/authorize  → écran de consentement
  │  POST /api/oauth/token  (code + PKCE S256 + resource)
  │◀── access token (1 h) + refresh token (30 j, rotatif)
  │  POST /api/mcp  Authorization: Bearer paradeos_oat_…
```

Garanties côté serveur :

- **PKCE S256 obligatoire** — `plain` est refusé, les codes vivent 60 s
  et sont à usage unique (consommation atomique).
- **Audience validée** (RFC 8707) — un token émis pour une autre
  ressource est rejeté.
- **Refresh rotatifs** — rejouer un refresh déjà échangé révoque toute
  la session, c'est la signature d'un vol de token.
- **Redirect URIs en liste blanche**, comparaison exacte ; HTTPS exigé
  sauf loopback.
- **Scopes** — `mcp:read` et `mcp:write`. Un connecteur en lecture seule
  reçoit un 403 sur les tools d'écriture.
- Codes et tokens **stockés hashés** (SHA-256), jamais en clair.

L'autorisation exige une session Supabase : seuls les membres de
l'équipe peuvent approuver un client.

### Révoquer

Réglages → Intégrations → « Connecteurs autorisés » → icône corbeille.
Le client devra redemander l'accès.

## Setup — HTTP + token personnel

Pour un client qui ne sait pas faire OAuth. Génère un token sur
`/settings/integrations`, puis :

```jsonc
{
  "mcpServers": {
    "paradeos": {
      "url": "https://<paradeos-domain>/api/mcp",
      "headers": { "Authorization": "Bearer paradeos_pat_…" }
    }
  }
}
```

Ou en une commande : `claude mcp add --transport http paradeos
https://<domain>/api/mcp --header "Authorization: Bearer paradeos_pat_…"`.

Ces tokens portent tous les scopes et n'expirent pas — d'où la
préférence pour OAuth.

## Tools exposés

### Reads
- `list_projects` (status, kind, recherche)
- `get_project` (par id ou nom)
- `list_tasks` (project, assignee, status, openOnly)
- `list_my_tasks` — mes tâches ouvertes
- `list_meetings` (project, since)
- `get_meeting` — détail + propositions LLM
- `get_meeting_transcript` — transcript brut seul, sans les propositions
- `list_my_time` (period, project) — total en minutes
- `list_claude_activity` (date ou from/to) — blocs Claude Code à imputer,
  avec `segmentIds` à passer à `log_time`
- `list_contacts` / `list_entities`
- `list_notes` — filtres subjectType+subjectId, kind, authorId, mine, search, since/until
- `get_note` — contenu intégral par id

### Writes (scope `mcp:write`)
- `create_task` — assignée à toi par défaut
- `complete_task` — bascule en `done`
- `log_time` — créneau planned ou actual ; avec `claudeSegmentIds`, impute
  un bloc de `list_claude_activity` (il sort de la liste, et y revient si le
  créneau est supprimé)
- `update_time_entries` — modifie un lot de créneaux (≤ 200, ids de
  `list_my_time`) : patch par créneau, `null` vide un rattachement, tout ou
  rien, seuls les créneaux de l'utilisateur
- `update_claude_activity` — corrige un lot de segments Claude Code
  (≤ 500, `segmentIds` de `list_claude_activity`) : bornes et projet, même
  règles ; un segment en cours est réécrit par le mod au prochain envoi
- `add_note` — polymorphique (project/contact/etc.)
- `update_note` — patch partiel (titre, contenu, type, sujet, date) ; auteur
  ou admin seulement, les mentions ne sont pas réindexées
- `delete_note` — suppression définitive en deux temps : aperçu sans
  `confirm`, suppression (pièces jointes comprises) avec `confirm=true`
- `create_meeting` — réunion depuis un transcript collé (+ participants)
- `update_meeting` — titre, date, provenance, projet, résumé, participants
  (patch partiel)
- `set_meeting_transcript` — pose / complète le transcript d'une réunion
  existante (`mode` replace|append ; écraser exige `confirmed`)
- `extract_meeting` — lance l'extraction LLM (résumé + propositions).
  Compter jusqu'à ~4 min.
- `create_contact` / `update_contact`, `create_entity` / `update_entity`
- `delete_contact` / `delete_entity` — suppression définitive en deux temps :
  impact sans `confirm`, suppression avec `confirm=true`

### Facturation (scope `mcp:write` pour les écritures)
- `list_project_invoices` — devis, jalons, factures libres, avoirs d'un projet
- `add_project_milestone` — jalon de facturation en brouillon (% du devis
  Dougs / du projet, ou montant HT)
- `update_project_milestone` — patch partiel ; émis ou payé : échéance,
  note et projet seulement, brouillon Dougs non resynchronisé (signalé)
- `delete_project_milestone` — brouillon seulement, en deux temps (aperçu,
  puis `confirm=true`)
- `merge_project_milestones` — fusionne deux jalons sur la même facture Dougs
  (doublon né d'un brouillon finalisé dans Dougs), en deux temps
- `audit_project_milestones` — jalons dont l'id Dougs ne désigne aucune
  facture émise, références partagées par plusieurs jalons
- `list_coworking_contracts` / `get_coworking_contract` /
  `create_coworking_contract` / `update_coworking_contract`
- `list_coworking_invoices` / `create_coworking_invoice` /
  `update_coworking_invoice`
- `generate_next_coworking_invoice` — facture suivante d'un contrat, même
  helper que la fiche contrat et le cron (marque, TVA, `billedBy` hérité)
- `push_project_quote`, `push_project_milestone_invoice`,
  `push_coworking_invoice` — brouillons Dougs
- `update_dougs_invoice_draft`, `send_document_to_client` — retouche d'un
  brouillon, puis finalisation + envoi en deux temps (aperçu, confirmation)
- `send_due_coworking_invoices` — envoi groupé des factures coworking dues
  (bouton de la page Coworking) : liste sans `confirm`, envoi des
  `invoiceIds` relus avec `confirm=true`

### Search
- `search_all` — full-text sur projets, tâches, contacts, entités, meetings, **notes**

## Resources (URIs)

- `paradeos://projects` — liste compacte
- `paradeos://projects/{id}` — JSON d'un projet
- `paradeos://meetings/{id}` — markdown du résumé
- `paradeos://tasks/today` — mes tâches du jour
- `paradeos://tasks/overdue` — mes tâches en retard

## Prompts

Slash commands disponibles dans les clients qui exposent les prompts MCP :

- `/plan_my_week` — planifie ta semaine depuis tâches + meetings + relances
- `/project_summary <project>` — synthèse markdown d'un projet
- `/commercial_brief` — liste des projets à relancer

## Multi-user

Chaque membre autorise son propre connecteur : le `userId` du token
devient le contexte d'exécution. Les tools `my_*` filtrent sur ce user ;
les autres (projets, contacts, etc.) sont team-wide.
