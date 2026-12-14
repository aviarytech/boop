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

The four signing secrets live in the **`android-release` environment** (Settings → Environments),
not at repository level. Repository secrets are handed to every workflow run, including
`pull_request` runs from any branch in this repo, so anyone who can push a branch could open a
PR whose workflow prints the keystore. Environment secrets only reach a job that names the
environment (`android-release` in `mobile-build.yml`) *and* passes its deployment rule, which
allows `v*` tags only. Until all four exist the job skips with a warning, and the rest of the
release (iOS) is unaffected.

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | The upload keystore (`.jks`), base64-encoded: `base64 -i upload.jks \| pbcopy` on macOS |
| `ANDROID_KEYSTORE_PASSWORD` | The keystore password |
| `ANDROID_KEY_ALIAS` | The alias of the upload key inside the keystore. GitHub masks secret values everywhere in the logs, so pick something distinctive such as `boop-upload`, not a common word like `upload` |
| `ANDROID_KEY_PASSWORD` | The password of that key (often the same as the keystore password) |

### Setting up the environment

Secret values can't be read back once saved, so moving them means entering them again from the
keystore file and its passwords. A repo admin does this once:

1. **Create the environment.** Settings → Environments → New environment → `android-release`.
2. **Limit it to release tags.** Under *Deployment branches and tags* choose *Selected branches
   and tags*, then *Add deployment branch or tag rule* → **Ref type: Tag**, pattern `v*`. Add no
   branch rules. Releases run on their tag (`refs/tags/v1.0.11`), so they pass; a `pull_request`
   or branch run of the same job is refused before any secret is handed over.
3. **Optional: required reviewer.** Tick *Required reviewers* and add Brian. Each release's
   Android job then waits for approval (iOS doesn't). Approve within a day: the job downloads the
   web build artifact, which is kept for one day.
4. **Add the four secrets to the environment** (*Environment secrets* → *Add secret*), or from a
   terminal in the folder holding `upload.jks`:

   ```sh
   base64 -i upload.jks | gh secret set ANDROID_KEYSTORE_BASE64 --env android-release --repo aviarytech/boop
   gh secret set ANDROID_KEYSTORE_PASSWORD --env android-release --repo aviarytech/boop   # prompts for the value
   gh secret set ANDROID_KEY_ALIAS --env android-release --repo aviarytech/boop
   gh secret set ANDROID_KEY_PASSWORD --env android-release --repo aviarytech/boop
   gh secret list --env android-release --repo aviarytech/boop                            # expect all four
   ```

5. **Delete the repository-level copies**, so PR runs can't reach them any more:

   ```sh
   for s in ANDROID_KEYSTORE_BASE64 ANDROID_KEYSTORE_PASSWORD ANDROID_KEY_ALIAS ANDROID_KEY_PASSWORD; do
     gh secret delete "$s" --repo aviarytech/boop
   done
   gh secret list --repo aviarytech/boop | grep ANDROID_   # expect no output
   ```

   Do this after step 4: while a repository copy exists, the environment job still falls back
   to it, so the order never leaves a release without a key.

The tag rule checks the tag name, not who made it. Anyone with write access can push a `v*` tag
on a commit whose workflow has been edited, so the required reviewer in step 3, or a tag ruleset
that limits who may create `v*` tags (Settings → Rules → Rulesets → New tag ruleset), is what
stops that.

If the repository copies were ever exposed (a PR run printed them, say), treat the upload key as
leaked: make a new one and ask Google Play support to reset the upload key.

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
