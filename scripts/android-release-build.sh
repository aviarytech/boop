#!/usr/bin/env bash
# Builds a signed Android release of Boop: an AAB for Google Play and an APK for direct install.
#
# Run from the repo root after `npx cap sync android`. Inputs (environment):
#   BOOP_ANDROID_KEYSTORE_PATH      path to the upload keystore (.jks), already decoded
#   BOOP_ANDROID_KEYSTORE_PASSWORD  keystore password
#   BOOP_ANDROID_KEY_ALIAS          key alias inside the keystore
#   BOOP_ANDROID_KEY_PASSWORD       key password
#   BOOP_VERSION_CODE               Android versionCode (positive integer, must only go up)
#   BOOP_VERSION_NAME               Android versionName, e.g. 1.0.11
#   BOOP_OUT_DIR                    where to put boop-<name>-<code>.aab/.apk (default: android-release)
#
# The build fails unless both outputs are signed by the key in the keystore.
# Secrets are passed to Gradle through the environment only and are never printed.
set -euo pipefail

fail() { echo "::error::$*" >&2; exit 1; }

for var in BOOP_ANDROID_KEYSTORE_PATH BOOP_ANDROID_KEYSTORE_PASSWORD BOOP_ANDROID_KEY_ALIAS \
  BOOP_ANDROID_KEY_PASSWORD BOOP_VERSION_CODE BOOP_VERSION_NAME; do
  [ -n "${!var:-}" ] || fail "$var is not set"
done
[ -f "$BOOP_ANDROID_KEYSTORE_PATH" ] || fail "keystore not found at BOOP_ANDROID_KEYSTORE_PATH"

# Google Play accepts versionCode 1..2100000000.
[[ "$BOOP_VERSION_CODE" =~ ^[1-9][0-9]{0,9}$ ]] && [ "$BOOP_VERSION_CODE" -le 2100000000 ] \
  || fail "BOOP_VERSION_CODE must be an integer from 1 to 2100000000 (got '$BOOP_VERSION_CODE')"
[[ "$BOOP_VERSION_NAME" =~ ^[0-9A-Za-z][0-9A-Za-z.+_-]{0,99}$ ]] \
  || fail "BOOP_VERSION_NAME '$BOOP_VERSION_NAME' is not a plain version (letters, digits, . + _ -)"

out_dir="${BOOP_OUT_DIR:-android-release}"
mkdir -p "$out_dir"
out_dir="$(cd "$out_dir" && pwd)"

# Clear earlier outputs so a stale file from a previous run can never be picked up.
rm -rf android/app/build/outputs/bundle/release android/app/build/outputs/apk/release

(
  cd android
  ./gradlew --no-daemon \
    -PboopVersionCode="$BOOP_VERSION_CODE" \
    -PboopVersionName="$BOOP_VERSION_NAME" \
    bundleRelease assembleRelease
)

aab=android/app/build/outputs/bundle/release/app-release.aab
apk=android/app/build/outputs/apk/release/app-release.apk
[ -f "$aab" ] || fail "no AAB at $aab"
# An unsigned build would be app-release-unsigned.apk, so a missing app-release.apk means signing did not apply.
[ -f "$apk" ] || fail "no signed APK at $apk (signing config did not apply)"

sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
[ -n "$sdk" ] || fail "ANDROID_HOME is not set; cannot find apksigner"
build_tools="$(ls "$sdk/build-tools" | sort -V | tail -1)"
apksigner="$sdk/build-tools/$build_tools/apksigner"

# SHA-256 certificate digests as lowercase hex without colons, one per line, de-duplicated.
# Matches both "SHA256: AB:CD:…" (keytool) and "certificate SHA-256 digest: abcd…" (apksigner,
# whose line prefix changed across build-tools versions: "Signer #1 …" up to 36, "V3.0 Signer: …"
# from 37, with a "(minSdkVersion=…)" suffix in 38).
sha256_digests() {
  grep -oiE '(SHA256: ([0-9A-F]{2}:){31}[0-9A-F]{2}|certificate SHA-256 digest: [0-9a-f]{64})' \
    | awk '{print $NF}' | tr -d ':' | tr 'A-F' 'a-f' | sort -u || true
}

# Fails unless every signer certificate in $2 (one digest per line) is the keystore's.
require_keystore_cert() {
  local what="$1" digests="$2"
  [ -n "$digests" ] || fail "could not read any signer certificate from the $what"
  [ "$digests" = "$expected_sha256" ] \
    || fail "the $what is signed by a different certificate than the keystore's (found: $(echo "$digests" | tr '\n' ' '))"
}

expected_sha256="$(keytool -list -v -keystore "$BOOP_ANDROID_KEYSTORE_PATH" \
  -storepass:env BOOP_ANDROID_KEYSTORE_PASSWORD -alias "$BOOP_ANDROID_KEY_ALIAS" | sha256_digests)"
[ -n "$expected_sha256" ] || fail "could not read the certificate fingerprint for the key alias"
[ "$(echo "$expected_sha256" | wc -l)" -eq 1 ] || fail "the key alias has more than one certificate fingerprint"

# APK: full apksigner verification, then every signer must be the keystore's certificate.
apk_certs="$("$apksigner" verify --verbose --print-certs "$apk")" || fail "apksigner rejected $apk"
require_keystore_cert "APK" "$(printf '%s\n' "$apk_certs" | sha256_digests)"

# AAB: jarsigner checks the signature is intact, keytool reads who signed it.
aab_check="$(jarsigner -verify "$aab" 2>&1)" || fail "jarsigner rejected $aab"
# Here-string, not a pipe: grep -q stops reading at the first match, and under pipefail the
# writer's broken pipe would turn a verified AAB into a failure.
grep -q '^jar verified\.' <<<"$aab_check" || fail "AAB is not signed: $aab_check"
require_keystore_cert "AAB" "$(keytool -printcert -jarfile "$aab" | sha256_digests)"

base="boop-${BOOP_VERSION_NAME}-${BOOP_VERSION_CODE}"
cp "$aab" "$out_dir/$base.aab"
cp "$apk" "$out_dir/$base.apk"

echo "Signed Android release built: $base (versionCode $BOOP_VERSION_CODE, versionName $BOOP_VERSION_NAME)"
echo "Upload certificate SHA-256: $expected_sha256"
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  {
    echo "### Android release $BOOP_VERSION_NAME ($BOOP_VERSION_CODE)"
    echo
    echo "- \`$base.aab\` (Google Play) and \`$base.apk\` (direct install), both signed and verified"
    echo "- Upload certificate SHA-256: \`$expected_sha256\`"
  } >> "$GITHUB_STEP_SUMMARY"
fi
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "base=$base" >> "$GITHUB_OUTPUT"
  echo "out_dir=$out_dir" >> "$GITHUB_OUTPUT"
fi
