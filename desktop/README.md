# Parade Temps

Suivi automatique du temps pour l'équipe, branché sur Parade OS. Inspiré de
TraceTime : l'app relève ce qui est au premier plan, détecte les pauses, et
Parade OS propose un projet pour chaque séance. On valide sa journée dans
`/temps` ; rien ne compte avant.

## Installer (membre de l'équipe)

1. Télécharger `ParadeTemps.zip` depuis Parade OS (Réglages, Intégrations,
   App Parade Temps) ou la dernière Release GitHub `desktop-v*`.
2. Dézipper, glisser **Parade Temps** dans Applications.
3. Première ouverture : clic droit sur l'app, **Ouvrir**, puis confirmer (l'app
   n'est pas notarisée par Apple, c'est voulu : pas de compte développeur).
   Si macOS bloque encore : `xattr -dr com.apple.quarantine "/Applications/Parade Temps.app"`.
4. Autoriser **Accessibilité** (Réglages Système, Confidentialité et
   sécurité) : sans elle, pas de titres de fenêtre.
5. Dans le menu de l'icône horloge : **Se connecter à Parade OS**, valider
   dans le navigateur. Au premier passage sur Safari, Chrome, Arc…, macOS
   demande d'autoriser l'**Automatisation** : c'est ce qui lit l'adresse de
   l'onglet actif, sans extension.
6. Cocher **Lancer à l'ouverture de session**.

Pas d'icône horloge ? Sur un MacBook à encoche, une barre de menus pleine
cache les icônes qui débordent. Rouvrir l'app (Spotlight, « Parade Temps »)
affiche sa fenêtre ; pour retrouver l'icône, retirer quelques icônes de la
barre (Cmd + glisser hors de la barre).

## Ce qui est capté, et ce qui ne l'est pas

- Capté : l'app au premier plan, le titre de sa fenêtre, l'hôte et le chemin
  de l'onglet actif (jamais la query string), les débuts et fins d'absence.
- Jamais : l'écran, le contenu des pages, les frappes.
- Mode privé dans le menu ; niveaux par app (complet, anonyme, exclu) dans
  les réglages de Parade OS. Les gestionnaires de mots de passe sont exclus
  d'office.
- Chacun ne voit que ses propres relevés ; le détail est effacé 7 jours après
  validation.

## Construire et publier (mainteneur)

```bash
./scripts/create-signing-cert.sh   # une fois : certificat de signature stable
swift test                         # logique pure
./scripts/build-app.sh             # dist/Parade Temps.app
./scripts/release.sh 0.2.0         # Release GitHub + version annoncée aux apps
```
