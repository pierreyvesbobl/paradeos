# Parade Temps (app Mac) : repères pour un agent

App de barre de menus qui relève l'activité (app au premier plan, titre de
fenêtre, URL de l'onglet actif) et la pousse à Parade OS. Usage interne, pas
de store, pas de compte développeur Apple. Lis `README.md` pour l'installation.

- **Le métier vit côté serveur**, pas ici : rattachement aux projets
  (`lib/desktop/classify.ts`), blocs de la grille (`lib/desktop/blocks.ts`),
  validation de journée (`lib/actions/desktop-activity.ts`). L'app ne fait que
  capter, fusionner en segments, appliquer la confidentialité, envoyer.
- **Contrat d'API** : `lib/schemas/desktop-activity.ts` ↔ `Sources/ParadeTemps/Api.swift`
  et `Segment` dans `Sources/ParadeTempsCore/Segmenter.swift`. Les changer dans
  le même commit.
- **Auth** : même jeton que `/api/mcp` (OAuth PKCE, retour sur
  `paradetemps://oauth/callback`, autorisé dans `app/api/oauth/register/route.ts`),
  ou jeton personnel `paradeos_pat_`. Jetons dans le trousseau.
- **Rien n'est du réalisé** tant que l'humain n'a pas validé dans `/temps`.
- **Permissions** : Accessibilité (titres), Automatisation par navigateur
  (URL). Jamais d'enregistrement d'écran. Elles tiennent à l'identité de
  signature : toujours signer avec le certificat « Parade Temps »
  (`scripts/create-signing-cert.sh`), sinon chaque build les fait perdre.
- **Sobriété** : relevé toutes les 5 s + à chaque changement d'app, Apple
  Event au navigateur seulement si le titre a changé, envoi toutes les 2 min,
  disque toutes les 30 s. Ne pas ajouter de boucle plus serrée.
- Vérifier : `swift test` (logique pure de `ParadeTempsCore`), puis
  `scripts/build-app.sh` et lancer `dist/Parade Temps.app`.
- Publier : `scripts/release.sh <version>` (Release GitHub + `lib/desktop/release.ts`).
