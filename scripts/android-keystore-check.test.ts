/**
 * scripts/android-keystore-check.sh must fail loudly (an ::error:: line, non-zero exit) on a
 * wrong key alias or keystore password, instead of the release script exiting silently.
 * Uses a throwaway keystore made here; skipped when no working keytool is on PATH.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

const SCRIPT = join(import.meta.dir, "android-keystore-check.sh");
const hasKeytool = Bun.spawnSync(["keytool", "-help"], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;
const dir = mkdtempSync(join(tmpdir(), "boop-keystore-check-"));
const keystore = join(dir, "throwaway.jks");
const password = randomBytes(16).toString("hex");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(env: Record<string, string>) {
  const result = Bun.spawnSync(["bash", SCRIPT], { env: { PATH: process.env.PATH ?? "", ...env }, stdout: "pipe", stderr: "pipe" });
  return { code: result.exitCode, stdout: result.stdout.toString().trim(), stderr: result.stderr.toString() };
}

describe.skipIf(!hasKeytool)("android-keystore-check.sh", () => {
  const made = hasKeytool && Bun.spawnSync([
    "keytool", "-genkeypair", "-noprompt", "-keystore", keystore, "-storetype", "PKCS12", "-alias", "boop-test",
    "-keyalg", "RSA", "-keysize", "2048", "-validity", "1", "-dname", "CN=Boop throwaway test key",
    "-storepass:env", "KS_PASS", "-keypass:env", "KS_PASS",
  ], { env: { ...process.env, KS_PASS: password }, stdout: "ignore", stderr: "ignore" }).exitCode === 0;
  const base = () => ({ BOOP_ANDROID_KEYSTORE_PATH: keystore, BOOP_ANDROID_KEYSTORE_PASSWORD: password, BOOP_ANDROID_KEY_ALIAS: "boop-test" });

  test("prints the one SHA-256 fingerprint for the right alias and password", () => {
    expect(made).toBe(true);
    const { code, stdout } = run(base());
    expect(code).toBe(0);
    expect(stdout).toMatch(/^[0-9a-f]{64}$/);
  });

  test("a wrong alias fails with an ::error::", () => {
    const { code, stdout, stderr } = run({ ...base(), BOOP_ANDROID_KEY_ALIAS: "not-the-alias" });
    expect(code).not.toBe(0);
    expect(stdout).toBe("");
    expect(stderr).toMatch(/^::error::.*ANDROID_KEY_ALIAS/m);
  });

  test("a wrong keystore password fails with an ::error:: that never echoes it", () => {
    const { code, stdout, stderr } = run({ ...base(), BOOP_ANDROID_KEYSTORE_PASSWORD: "wrong-password" });
    expect(code).not.toBe(0);
    expect(stdout).toBe("");
    expect(stderr).toMatch(/^::error::.*ANDROID_KEYSTORE_PASSWORD is wrong/m);
    expect(stderr).not.toContain("wrong-password");
  });

  test("an alias holding only a certificate (no private key) fails with an ::error::", () => {
    const cert = join(dir, "cert.pem");
    const env = { ...process.env, KS_PASS: password };
    expect(Bun.spawnSync(["keytool", "-exportcert", "-rfc", "-keystore", keystore, "-alias", "boop-test", "-storepass:env", "KS_PASS", "-file", cert], { env, stdout: "ignore", stderr: "ignore" }).exitCode).toBe(0);
    expect(Bun.spawnSync(["keytool", "-importcert", "-noprompt", "-keystore", keystore, "-alias", "cert-only", "-storepass:env", "KS_PASS", "-file", cert], { env, stdout: "ignore", stderr: "ignore" }).exitCode).toBe(0);
    const { code, stdout, stderr } = run({ ...base(), BOOP_ANDROID_KEY_ALIAS: "cert-only" });
    expect(code).not.toBe(0);
    expect(stdout).toBe("");
    expect(stderr).toMatch(/^::error::.*only a certificate/m);
  });

  test("a file that is not a keystore, or no file, fails with an ::error::", () => {
    const junk = join(dir, "junk.jks");
    writeFileSync(junk, "not a keystore");
    for (const path of [junk, join(dir, "missing.jks")]) {
      const { code, stderr } = run({ ...base(), BOOP_ANDROID_KEYSTORE_PATH: path });
      expect(code).not.toBe(0);
      expect(stderr).toMatch(/^::error::/m);
    }
  });
});
