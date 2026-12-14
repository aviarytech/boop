#!/usr/bin/env bash
# Opens the release key in the upload keystore and prints its certificate SHA-256
# (lowercase hex, no colons) on stdout. Fails loudly, with a GitHub ::error::, when the
# keystore password or key alias is wrong, so a bad secret stops the release before Gradle
# runs instead of exiting silently part-way through.
#
# Inputs (environment): BOOP_ANDROID_KEYSTORE_PATH, BOOP_ANDROID_KEYSTORE_PASSWORD,
# BOOP_ANDROID_KEY_ALIAS. Secrets are passed to keytool through the environment only.
#
# The key password is not checked here: keytool ignores it for PKCS12 keystores. Gradle
# checks it when it signs.
set -euo pipefail

fail() { echo "::error::$*" >&2; exit 1; }

for var in BOOP_ANDROID_KEYSTORE_PATH BOOP_ANDROID_KEYSTORE_PASSWORD BOOP_ANDROID_KEY_ALIAS; do
  [ -n "${!var:-}" ] || fail "$var is not set"
done
[ -f "$BOOP_ANDROID_KEYSTORE_PATH" ] || fail "keystore not found at BOOP_ANDROID_KEYSTORE_PATH"
command -v keytool >/dev/null || fail "keytool is not on PATH"

# keytool prints its errors on stdout, so capture everything and check the exit status
# before parsing; piping it straight into grep hid the failure.
if ! listing="$(keytool -list -v -keystore "$BOOP_ANDROID_KEYSTORE_PATH" \
    -storepass:env BOOP_ANDROID_KEYSTORE_PASSWORD -alias "$BOOP_ANDROID_KEY_ALIAS" 2>&1)"; then
  reason="$(printf '%s\n' "$listing" | grep -m1 -i 'keytool error' || true)"
  case "$reason" in
    *"password was incorrect"*|*"Integrity check failed"*|*"BadPaddingException"*)
      fail "keytool could not open the keystore: ANDROID_KEYSTORE_PASSWORD is wrong for this keystore" ;;
    *"does not exist"*)
      fail "keytool found no key under ANDROID_KEY_ALIAS in this keystore" ;;
    *)
      fail "keytool could not read the key alias from the keystore: ${reason:-no keytool error message}" ;;
  esac
fi

# A trusted-certificate entry has a fingerprint but no private key, so Gradle could not sign
# with it; catch that here too.
# Here-string, not a pipe: grep -q stops at the first match and pipefail would flag the writer.
grep -q '^Entry type: PrivateKeyEntry' <<<"$listing" \
  || fail "the key alias in ANDROID_KEY_ALIAS holds only a certificate, not a private key; use the upload key's alias"

digests="$(printf '%s\n' "$listing" | grep -oiE 'SHA256: ([0-9A-F]{2}:){31}[0-9A-F]{2}' \
  | awk '{print $NF}' | tr -d ':' | tr 'A-F' 'a-f' | sort -u || true)"
[ -n "$digests" ] || fail "keytool opened the key alias but printed no SHA-256 certificate fingerprint"
[ "$(printf '%s\n' "$digests" | wc -l | tr -d ' ')" -eq 1 ] || fail "the key alias has more than one certificate fingerprint"
printf '%s\n' "$digests"
