# Boop checklist provenance demo

Allow about three minutes after dependencies are installed. Run from this
checkout with Bun 1.3.5 and Node 22 or newer. The browser uses the real Boop UI
with the in-memory test backend on loopback. It needs no Boop account or secrets.

1. Install dependencies and start the loopback fixture. Leave it running.

   ```sh
   bun install --frozen-lockfile
   bun tests/fixtures/server.mjs --port 5173
   ```

2. Run this in a second terminal and open the printed URL in your browser.
   The URL lands at the dashboard, signed in as the fixture owner.

   ```sh
   curl -fsS http://127.0.0.1:5173/__e2e/seed \
     -H 'Content-Type: application/json' \
     -d '{"actionRecordStatus":"signed"}' |
     bun -e 'const { token } = await Bun.stdin.json(); const url = new URL("/__e2e/start", "http://127.0.0.1:5173"); url.search = new URLSearchParams({ token, path: "/d" }); console.log(url.href)'
   ```

3. Click **Create new list or note** → **List** → **Blank List**. Name it
   **Demo checklist**, then click **Create List** → **Go to list**.
4. Enter **Pack samples** in **Add item…** and click **Add**. The new task
   appears unchecked.
5. Click **Share** → **Originals Provenance**. Find **List creation record**.
   It shows a fixture signature. Its DID is unresolved in the local fixture,
   so the detail says the browser could not independently verify the signature.
6. Click **Save Bitcoin snapshot**. Boop shows a SHA-256 fingerprint and
   **Pending Bitcoin evidence**. Click **Check snapshot and Bitcoin evidence**.
   Expect **List matches this snapshot.**
7. Close sharing with **Done** and check off **Pack samples**. Reopen **Share**
   → **Originals Provenance** and check the same snapshot. Expect **List changed
   since this snapshot.** The saved fingerprint stays the same.
8. To show the simulated case, rerun step 2 with
   `{"lists":1,"actionRecordStatus":"signed","simulateAnchor":true}` as the JSON
   body. Open the new URL and select **Test List 1**, then open provenance
   and save a snapshot. The row says **Simulated (off-chain)** and has no
   explorer link.

The fixture resets when its server stops. It covers snapshot handling and
provenance labels. Live sign-in, DID resolution, and Bitcoin submission are
outside this fixture. A live verification demo would need a trusted Bitcoin
Core regtest node reachable from a non-production Convex backend and a matching
reveal transaction with six confirmations. The running app can save snapshots
while the separate submission workflow is pending (#282).
