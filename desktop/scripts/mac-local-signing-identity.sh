#!/bin/sh
# OPTIONAL, for a development Mac. Never run by a build or by Timon: you run it, once.
#
# Creates a self-signed code-signing certificate "Timon Local Signing" in your login keychain, so that
# "Timon Computer Use.app" can be signed with a stable identity:
#
#   ./mac-local-signing-identity.sh                     # create it
#   export TIMON_MAC_HELPER_SIGN_IDENTITY="Timon Local Signing"
#   npm run prepare:mac-helper                          # or native/macos-computer-use/build.sh
#
# Why: macOS ties the Accessibility and Screen Recording grants to the code signature. An ad-hoc
# signature is the hash of the code, so every rebuild of the helper looks like a different app and its
# grants are asked again. A certificate gives the signature an identity that does not change between
# builds, so the grants you gave once stay valid.
#
# What it does to your Mac, and when macOS asks for your password:
#   - It adds one certificate and its private key to your login keychain (nothing in the system keychain).
#   - macOS may show a dialog asking for your LOGIN KEYCHAIN PASSWORD (your Mac password) when the key is
#     imported, and again the first time `codesign` uses it ("codesign wants to sign using key ...":
#     choose Always Allow). Nothing else asks for a password, and this script never reads or stores it.
#   - The certificate is trusted for code signing for your user only, which is what makes `codesign`
#     accept it; macOS asks for your password again to record that trust.
#   - It is not valid for distributing Timon: only for your own builds. Release builds use a Developer ID.
#
# To remove it: Keychain Access, "login" keychain, My Certificates, "Timon Local Signing", Delete.
set -eu

NAME="Timon Local Signing"
KEYCHAIN="${KEYCHAIN:-$HOME/Library/Keychains/login.keychain-db}"

if [ "$(uname -s)" != "Darwin" ]; then echo "mac-local-signing-identity.sh: macOS only." >&2; exit 1; fi

if security find-identity -v -p codesigning "$KEYCHAIN" | grep -q "\"$NAME\""; then
  echo "\"$NAME\" already exists in your keychain: nothing to do."
  echo "Use it with: export TIMON_MAC_HELPER_SIGN_IDENTITY=\"$NAME\""
  exit 0
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
# A throwaway passphrase for the temporary PKCS#12 file only; it never leaves this process and the file is
# deleted on exit. It is not your keychain password.
P12_PASS="$(openssl rand -hex 16)"

cat > "$TMP/openssl.cnf" <<CONF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $NAME
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
CONF

openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -config "$TMP/openssl.cnf" \
  -keyout "$TMP/key.pem" -out "$TMP/cert.pem" >/dev/null 2>&1
openssl pkcs12 -export -inkey "$TMP/key.pem" -in "$TMP/cert.pem" -name "$NAME" \
  -passout "pass:$P12_PASS" -out "$TMP/identity.p12" >/dev/null 2>&1

echo "macOS may now ask for your login keychain password (your Mac password) to import the key."
security import "$TMP/identity.p12" -k "$KEYCHAIN" -P "$P12_PASS" -T /usr/bin/codesign >/dev/null

echo "macOS may ask for your password once more, to trust the certificate for code signing (your user only)."
security add-trusted-cert -r trustRoot -p codeSign -k "$KEYCHAIN" "$TMP/cert.pem"

# Lets codesign use the key without a prompt each time. Needs the keychain password: when it is not given
# here, the first `codesign` shows the "Always Allow" dialog instead, which does the same.
if [ -n "${KEYCHAIN_PASSWORD:-}" ]; then
  security set-key-partition-list -S apple-tool:,apple: -s -k "$KEYCHAIN_PASSWORD" "$KEYCHAIN" >/dev/null
fi

if security find-identity -v -p codesigning "$KEYCHAIN" | grep -q "\"$NAME\""; then
  echo "Done. Use it with: export TIMON_MAC_HELPER_SIGN_IDENTITY=\"$NAME\""
  echo "At the first build, if macOS asks whether codesign may use the key, choose Always Allow."
else
  echo "The certificate was imported but is not listed as a valid code-signing identity." >&2
  echo "Open Keychain Access, find \"$NAME\" and set Trust > Code Signing to Always Trust." >&2
  exit 1
fi
