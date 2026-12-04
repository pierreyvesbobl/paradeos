#!/usr/bin/env bash
# Crée, une fois pour toutes, le certificat auto-signé « Parade Temps » qui
# signe l'app (sans compte développeur Apple). À lancer sur le Mac qui
# construit les versions ; les autres membres de l'équipe n'en ont pas besoin.
#
# Pourquoi : macOS rattache les permissions (Accessibilité, Automatisation)
# à l'identité de signature. Signée toujours avec ce même certificat, l'app
# garde ses permissions d'une mise à jour à l'autre.
#
# macOS demande le mot de passe de session pour approuver le certificat.
set -euo pipefail
NAME="Parade Temps"
DIR="$(mktemp -d)"
trap 'rm -rf "$DIR"' EXIT

if security find-identity -v -p codesigning | grep -q "\"$NAME\""; then
  echo "Le certificat « $NAME » existe déjà."
  exit 0
fi

cat > "$DIR/cert.cnf" <<CNF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $NAME
O = Parade
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
CNF

openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
  -keyout "$DIR/key.pem" -out "$DIR/cert.pem" -config "$DIR/cert.cnf"
PASS="$(openssl rand -hex 12)"
openssl pkcs12 -export -legacy -inkey "$DIR/key.pem" -in "$DIR/cert.pem" \
  -name "$NAME" -out "$DIR/cert.p12" -passout "pass:$PASS" 2>/dev/null \
  || openssl pkcs12 -export -inkey "$DIR/key.pem" -in "$DIR/cert.pem" \
       -name "$NAME" -out "$DIR/cert.p12" -passout "pass:$PASS"

security import "$DIR/cert.p12" -k "$HOME/Library/Keychains/login.keychain-db" \
  -P "$PASS" -T /usr/bin/codesign
security add-trusted-cert -r trustRoot -p codeSign \
  -k "$HOME/Library/Keychains/login.keychain-db" "$DIR/cert.pem"

security find-identity -v -p codesigning | grep "$NAME"
echo "Certificat « $NAME » prêt : scripts/build-app.sh signera avec."
