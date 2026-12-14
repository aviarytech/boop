# Android release builds

Publishing a GitHub release runs `.github/workflows/mobile-build.yml`. Next to the iOS
TestFlight lane, the `android-release` job builds a signed Android release and attaches two
files to the release:

- `boop-<version>-<code>.aab`: the bundle to upload to Google Play.
- `boop-<version>-<code>.apk`: the same build as an APK, for installing directly on a device.

Both are also kept as a workflow artifact named `android-release-<version>`.

Both files are signed with the *upload* key. Copies installed from Google Play are re-signed
with Google's app-signing key, so a phone with the sideloaded APK cannot update to the Play
build (or the other way round) without uninstalling first, which clears the app's local data.
Use the APK for testers; use Play for everyone else.

## Versions

- `versionName` is the release tag without a leading `v` (`v1.0.11` becomes `1.0.11`).
- `versionCode` is the workflow's run number (`github.run_number`), the same counter the iOS
  lane uses for its build number. It only goes up, which is what Google Play requires.

Local builds without these values keep the defaults in `android/app/build.gradle`
(`versionCode 1`, `versionName "1.0"`) and stay unsigned.

## Secrets

Add these four repository secrets (Settings → Secrets and variables → Actions). Until all four
exist the job skips with a warning, and the rest of the release (iOS) is unaffected.

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | The upload keystore (`.jks`), base64-encoded: `base64 -i upload.jks \| pbcopy` on macOS |
| `ANDROID_KEYSTORE_PASSWORD` | The keystore password |
| `ANDROID_KEY_ALIAS` | The alias of the upload key inside the keystore. GitHub masks secret values everywhere in the logs, so pick something distinctive such as `boop-upload`, not a common word like `upload` |
| `ANDROID_KEY_PASSWORD` | The password of that key (often the same as the keystore password) |

To make a new upload key (keep the file and passwords out of the repo):

```sh
keytool -genkeypair -keystore upload.jks -storetype PKCS12 -alias boop-upload \
  -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Boop"
```

With Google Play App Signing, this is the *upload* key: Google re-signs the app with its own
app-signing key. The job summary prints the upload certificate's SHA-256, which is the value
Play Console shows under App integrity → Upload key certificate.

## What the job checks

Before Gradle runs, `scripts/android-keystore-check.sh` opens the key alias with the keystore
password and stops the job with an error annotation if either is wrong (keytool's own failure
used to end the script without a message). The key password is checked by Gradle when it signs,
because keytool ignores it for PKCS12 keystores.

`scripts/android-release-build.sh` builds `bundleRelease` and `assembleRelease`, then fails
unless the APK passes `apksigner verify`, the AAB passes `jarsigner -verify`, and both are
signed by the keystore's certificate and nothing else. Every pull request runs the same script with a throwaway key generated on
the runner (the "Signed release smoke test" step), so a broken signing setup shows up before a
release does. That step also checks that a wrong alias and a wrong keystore password each fail
with an error.
