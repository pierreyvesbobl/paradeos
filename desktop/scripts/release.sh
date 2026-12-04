#!/usr/bin/env bash
# Publie une version de l'app : construit, signe, zippe, crée la Release
# GitHub (dépôt public : le lien de téléchargement marche sans compte), et
# aligne lib/desktop/release.ts pour que les apps installées proposent la
# mise à jour. Usage : scripts/release.sh 0.2.0
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION="${1:?Usage : scripts/release.sh <version>}"

echo "$VERSION" > VERSION
./scripts/build-app.sh
ZIP="dist/ParadeTemps.zip"
rm -f "$ZIP"
ditto -c -k --keepParent "dist/Parade Temps.app" "$ZIP"

sed -i '' "s/DESKTOP_LATEST_VERSION = \".*\"/DESKTOP_LATEST_VERSION = \"$VERSION\"/" ../lib/desktop/release.ts
git add VERSION ../lib/desktop/release.ts
# Rien à commiter si la version était déjà inscrite (première publication).
git diff --cached --quiet || git commit -m "chore(desktop): version $VERSION de l'app Mac"
git tag "desktop-v$VERSION"
git push origin HEAD "desktop-v$VERSION"

gh release create "desktop-v$VERSION" "$ZIP" \
  --title "Parade Temps $VERSION" \
  --notes "App Mac de suivi du temps (usage interne). Installation : dézipper, glisser dans Applications, clic droit puis Ouvrir la première fois." \
  --latest
echo "Publié : desktop-v$VERSION"
