# Dash Sites export

The existing dashboard has a separate **build target**, not a second app.
Its static output contains the same dashboard and charts with minified HTML,
CSS and JavaScript. No server code, images, source maps, database credentials,
or data snapshots are included.

## Build and upload

1. Run `npm run build` to build both the existing Replit application and the
   static Dash Sites export. Or rebuild only the export:
   `npm run build:dash-site -- https://dash-stats-dashboard.replit.app`
2. **Republish the Replit application first.** It needs the new stable
   `/site-assets/` image URLs and read-only CORS permissions before a
   `*.dash.site` site can use its data. This does not happen merely by building.
3. Open <https://dash.site/new>, sign in using DashPay, choose your name,
   select **Upload a site**, and upload
   `generated-artifacts/dash-site-upload.zip`. Review the cost before publishing.
   The ZIP contains `index.html` at its root.
4. Open the published `https://<your-name>.dash.site/` address.
   `/new` is the upload tool, **not** the address of your published dashboard.

The builder's preview does not execute JavaScript. Its blank dashboard preview
is not an indication that the published site cannot run the dashboard.
The exact export can also be inspected at `/dash-site-preview/` on Replit
after building (the separate production API still needs to be republished).

## Original live-data export

JavaScript executes in the visitor's browser; Dash Platform does not need to run
Express or a database. The static app reads the public Replit APIs over HTTPS.
The primary dashboard data refreshes every 60 seconds, just like the original.
Other sections retain the existing refresh behavior.

No scheduled publisher, Dash identity key, or recurring Platform writes are
needed. The code remains stored on Platform; data and images depend on the
public Replit service being available and are **not Platform-verified data**.
API errors are reported in the dashboard rather than replaced by invented data.

The Replit server permits anonymous GET/HEAD requests only for the five public
dashboard endpoints, from HTTPS `dash.site` and its subdomains. It does not
permit cross-origin credential use or writes.

## Size optimizations

- Images use stable external Replit URLs, including favicon and social image.
- No image files or base64/data-URI images are shipped.
- Production minification and tree-shaking; no development overlays or maps.
- Unused routing, toast and query-client providers omitted from this export.
- Removed the SVG noise texture, saving bytes and compositing work.
- Fonts remain externally hosted, as in the original.
- ZIP uses maximum deflate compression for transfer. Dash Sites separately
  compresses stored files; ZIP size is not a storage-fee estimate.

For the optional CLI publisher, Dash Sites documents `--brotli` as a further
storage optimization. The browser upload remains the supported simple path.
See <https://github.com/PastaPastaPasta/dash-sites#publish-a-site>.

## Stored daily snapshots for dashstats2.dash.site

The requested resilient version is a **different export target**:

```sh
npm run snapshot:prepare -- https://dash-stats-dashboard.replit.app
```

Output: `generated-artifacts/dash-site-snapshot-upload.zip`, containing the
dashboard's static code and `data/snapshot.json`. Upload this ZIP rather than
the original live-data ZIP. The snapshot version **does not fetch any data
from Replit in the visitor's browser**. It loads its published JSON from its
own Dash origin, including on a visitor's first visit. Images/fonts remain
external, as requested.

- Day, Week and Month are retained; Year is intentionally unavailable.
- Fee charts, supply, payout flow, network counts, DEX figures, and available
  shielded-pool observations are captured together.
- Unavailable source values remain unavailable; this does not repair upstream
  gaps or manufacture a complete history. A missing essential dashboard aborts
  the capture instead of publishing an empty snapshot.
- The window is anchored to capture time, not the visitor's current date. If
  publishing stops, the 30 days do **not** gradually disappear from the chart.
- The exact capture time is displayed. After 36 hours it warns that the daily
  update is overdue. A successful file reread does not reset capture time.
- A 60-second check rereads the stored snapshot; it does not write to Platform.
- Collection retries incomplete JSON responses as well as transport failures,
  with three complete validation attempts before refusing the update.
- The original daily 05:00 UTC schedule has a 17:17 UTC recovery window for
  failed reads. An already-published UTC day is skipped without another paid
  upload. GitHub schedules remain best-effort.
- Scheduled jobs inspect previous publishing results first. A failed or
  uncertain paid upload blocks unattended recovery until an operator inspects
  the stored site and funds and explicitly authorizes a manual publication.
- The local export is visible at `/dash-site-snapshot-preview/` after building.
  A full `npm run build` clears `dist`, so run `snapshot:prepare` again after it
  when needed. It is deliberately not fetched during every normal web build.

### Publisher installation and cost review

The current Replit web app remains an Autoscale web deployment. **Do not switch
it to Scheduled**; that would stop serving the existing website. A web server's
`setInterval` is not a reliable daily scheduler on Autoscale.

The official publishing tool requires Node 22+. The existing dashboard can
continue to run on Node 20; use Node 22+ in the publishing job:

```sh
node script/setup-dash-sites.mjs
npm run snapshot:prepare -- https://dash-stats-dashboard.replit.app
npm run snapshot:estimate
```

Setup builds the official CLI from a pinned revision in the ignored
`generated-artifacts/dash-sites-tools` directory. It runs dependency setup
without the application's secrets. Override `DASH_SITES_CLI` and, if needed,
`DASH_SITES_NODE` to use an already-installed compatible official publisher.

The dry run requires **no signing key** and does not submit state transitions.
It generates `generated-artifacts/dash-snapshot-publish-plan.json`, including a
conservative full-upload cost from the official CLI and compressed chunk stats.
If no usable cost estimate is returned, paid publishing is refused.

Daily updates reuse unchanged code chunks; normally only the small JSON and
changed manifest require new storage. A full-upload quote is conservative,
not a guarantee of actual spend. The on-chain key allowance is the real hard
spending limit; the application's per-run limit checks the estimate only.
The allowance is permission to spend, not funding. The identity must separately
hold enough Platform credits. Before any upload, the publisher runs a read-only
account check and requires both the identity balance and remaining restricted
key allowance to cover the conservative full-upload estimate plus a small
rounding margin. A credit top-up is performed in the owner's wallet, not by the
publishing key.

If a write fails partway through, leave the schedule paused and inspect the
proved site pointer, stored chunks and remaining funds before another attempt.
Stored chunks can be reused, but their fees have already been paid; a failed
run does not imply zero cost. Never claim an update succeeded until its
snapshot has been read back and verified.

Review the first-run quote before enabling payments. New daily snapshots
consume storage and transaction fees; old releases' chunks are **not**
automatically deleted. Retaining 30 days of displayed data does not mean older
published chunks have been erased or refunded. Cleanup would require separate
review and approval because it can affect other sites of the identity.

### Signing and enabling

#### Wallet approval without exporting a private key

The desktop wallet's Identities screen shows public keys, not exportable WIFs.
Use App Connect rather than asking the owner to export a private key. The
connector reuses the pinned official Dash Sites App Connect implementation,
including its encrypted wallet response and on-chain grant verification.

The secure destination for this setup is GitHub Actions' `DASH_SITES_KEY`.
The connector does **not** programmatically create a Replit Secret: the
available Replit Secrets form accepts user-supplied values, not a generated
key passed by a script. Do not work around this by writing `.env` files.
Site changes requested in Replit can be published through the GitHub workflow.

1. Obtain the repository's public secret-encryption key from
   `GET /repos/ericools/Dash-Stats/actions/secrets/public-key`. Save its `key`,
   `key_id`, and `repository: "ericools/Dash-Stats"` as
   `generated-artifacts/dash-wallet-connect/github-public-key.json`.
   These are public encryption details, not signing credentials.
2. After choosing a **total** allowance and expiry, run on Node 22+:
   `npm run snapshot:connect -- --github-public-key generated-artifacts/dash-wallet-connect/github-public-key.json --allowance-dash TOTAL_DASH --days DAYS`.
   `TOTAL_DASH` is the cumulative on-chain allowance, **not** the previously
   approved 0.1 DASH per-update estimate limit. `DAYS` must be 1–90.
3. Copy the printed `dashpay://connect` link. In the desktop wallet, press
   **Ctrl+O**, paste it, review the requested contract, allowance and expiry,
   then approve. The request expires in ten minutes; the process must remain
   running until approval. Restart the connection if that process is lost.
4. The script proves ownership of `dashstats2`, verifies a live contract-bound
   grant with an allowance and expiry, refuses a grant exceeding the requested
   limits, and encrypts the WIF with GitHub's public key using a libsodium
   sealed box. It saves **only ciphertext and public grant metadata** in
   `generated-artifacts/dash-wallet-connect/github-sealed-grant.json`. Neither
   the WIF nor a plaintext wallet session is printed or written to disk.
5. Send only `encrypted_value` and `key_id` from that file using
   `PUT /repos/ericools/Dash-Stats/actions/secrets/DASH_SITES_KEY`. Verify the
   secret's existence, pin `DASH_SITES_IDENTITY_ID` to the verified owner, and
   confirm the approved fee limit before enabling publishing. Remove the
   single-use sealed-grant file after successful installation. The connector
   itself never enables publishing or performs a paid site write.

The connection is limited to the Dash Sites contract, not just one site name.
It can authorize requested site-content updates as well as daily data uploads.
To revoke it, use **Settings → Connected apps → Disconnect** in the wallet.
After revocation, expiration, or exhaustion, publishing must stop rather than
fall back to an unrestricted identity key.

`npm run snapshot:connect -- --check` checks the installed official modules
without creating any key, connecting to a wallet, or writing to Platform.

Never put a key in chat, source control, a site file, or a command-line argument.
Prefer a dedicated, contract-bound publishing key with a limited allowance and
expiry, not the identity's master key. Store its WIF in **Replit Secrets** as
`DASH_SITES_KEY` if using Replit, or in the scheduler's own secret store.

Non-secret settings:

- `DASH_SITES_PUBLISH_ENABLED=true` — set only after approving the cost.
- `DASH_SITES_MAX_COST_DASH` — approved positive per-run estimate limit.
- `DASH_SITES_IDENTITY_ID` — optional pin of the owning identity; otherwise it
  is obtained from the proved resolution of `dashstats2`.

Then `npm run snapshot:publish` submits the update and reads back the exact
snapshot through the official proof-checking CLI. It verifies ownership, rejects
stale candidate snapshots, disallows unexpected files/symlinks in the upload,
and skips another capture on the same UTC day. Paid writes are not blindly
retried after a failure; public read requests have limited retries.

### Daily scheduling

**Nothing is scheduled or publishing merely because these files exist.**
Choose one scheduler; do not run concurrent publishers for the same identity.
The owner selected **GitHub Actions**. The Replit option below is an alternative
only, not an additional publisher to enable.

1. **Replit Scheduled Deployment:** create a separate publishing project from
   this repository with Node 22+. Build with
   `npm ci && node script/setup-dash-sites.mjs`. Its run command is:
   `sh -c 'npm run snapshot:prepare -- https://dash-stats-dashboard.replit.app && npm run snapshot:publish'`.
   Configure a once-daily schedule in Publishing and add the secret/settings
   above to that project. Keep the main web project's deployment unchanged.
2. **Optional GitHub Actions:** `.github/workflows/daily-dash-snapshot.yml`
   provides a once-daily run at **05:00 UTC**, plus a manual dry run. It is
   disabled for scheduled publishing until the repository's
   `DASH_SITES_PUBLISH_ENABLED` variable is set to `true`. Add the signing key
   to GitHub Actions secrets separately—Replit Secrets do not automatically
   transfer to GitHub. Add the approved cost limit as a repository variable.
   The workflow serializes publishers and retains the public cost report/ZIP.
   It requires this repository to be pushed to GitHub and Actions enabled.

Neither option is activated by this implementation. If Replit stops providing
source data, capture fails and the last published snapshot remains intact on
Dash Platform. A different publisher with an independent data source would be
needed to keep receiving *new* data during a Replit outage; that is not the
requested last-snapshot behavior.
