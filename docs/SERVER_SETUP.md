# Server Setup — cloud access for your workers

## Local machine setup (Windows / Mac dev or operator workstation)

1. Install Node 20+ (nodejs.org LTS) and Git.
2. ```
   git clone <repo> SOLAR-Proj && cd SOLAR-Proj
   npm install
   npx playwright install chromium
   ```
3. Create `.env` in the repo root (gitignored):
   ```
   ANTHROPIC_API_KEY=sk-ant-...
   SESSION_ENCRYPTION_KEY=<any long random string — keep it; it locks stored portal logins>
   ```
   (Local dev can skip AUTH_ENABLED; NEVER skip it on anything reachable
   from outside the machine.) Leave SERVER_HOST unset here: the server then
   listens on 127.0.0.1, so only this machine can reach it.
4. `npm run dev` → dashboard at http://localhost:4000. `npm run smoke` to
   verify the install.
5. Updating: `git pull && npm install && npx playwright install chromium && npm run smoke`
   (the browser step matters after a Playwright bump: npm never fetches the Chromium build the new
   version drives, and portal runs fail at launch without it) — DB migrations
   apply themselves on next start. Your DB lives at backend/data/ (or
   AUTOPILOT_DB_PATH); back it up before big pulls.
6. Windows notes: run commands in PowerShell; if `npx tsx` complains about
   execution policy, `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.
   Portal RECORDING (visible browser) always runs on a local machine like
   this — use the "Record this portal" button's generated command/.bat.
   A server started in a console window (`cmd /k npm start`, `start.bat`)
   turns QuickEdit off for that window at boot, so a click or text selection
   in it can no longer freeze the server (#360). No launcher change is needed;
   `AUTOPILOT_KEEP_QUICKEDIT=1` keeps QuickEdit on. Edit → Mark and Ctrl+S
   (scroll lock) still pause console output until Esc is pressed.


## Deploy (one VM, ~$20–40/mo: Hetzner / DigitalOcean / Lightsail; 4GB+ RAM)

> **The team's hosted server** (Docker behind Cloudflare Tunnel and Access, with backup timers and
> image deploys) follows [OPERATIONS_LINUX.md](OPERATIONS_LINUX.md). The bare-VM steps below (Caddy,
> a systemd unit running Node directly) remain an alternative.

```bash
git clone <repo> && cd SOLAR-Proj && npm install
npx playwright install --with-deps chromium
```

Create `/etc/solar-autopilot.env` (chmod 600):
```
AUTH_ENABLED=true
SERVER_HOST=0.0.0.0                     # listen beyond loopback ON PURPOSE (the default is 127.0.0.1)
SERVER_IS_SHARED=1                      # dashboard hides/relabels controls that read the SERVER'S disk (#439); detected anyway with the two lines above
ADMIN_EMAIL=you@company.com
ADMIN_PASSWORD=<strong password>        # first login; change after
ANTHROPIC_API_KEY=sk-ant-...
SESSION_ENCRYPTION_KEY=<openssl rand -hex 32>   # portal credentials at rest — LOSING THIS LOSES STORED LOGINS
ALLOWED_ORIGINS=https://autopilot.yourco.com     # lock CORS to your domain
AUTOPILOT_STATE_DIR=/var/lib/solar            # persistent disk: database, documents, backups, portal logins, draft ledger, runs, logs
PORTAL_HEADLESS=true
DOCUMENT_FETCH_BROWSER=0                # no headed-browser fallback for walled documents: a server has no display
PUBLIC_BASE_URL=https://autopilot.yourco.com   # client-facing links in emails; NEVER leave the localhost default in production
PORT=4000
TZ=America/Boise                        # the time zone of the agencies you file with: upload windows in business days are counted on this calendar
```

systemd unit (`/etc/systemd/system/solar.service`):
```
[Service]
WorkingDirectory=/opt/SOLAR-Proj
EnvironmentFile=/etc/solar-autopilot.env
ExecStart=/usr/bin/npx tsx backend/src/server.ts
Restart=always
[Install]
WantedBy=multi-user.target
```

HTTPS front door (Caddy — automatic certificates):
`caddy reverse-proxy --from autopilot.yourco.com --to localhost:4000`

One state root: `AUTOPILOT_STATE_DIR` puts every piece of state under one folder
(`backend/src/statePaths.ts`): `autopilot.sqlite`, `project-documents/`, `backups/`,
`portal-profiles/` (the live portal logins), `portal-drafts.jsonl` (the draft ledger),
`learn-runs/`, `replay-runs/`, `screenshots/`, `portal-debug/` and `logs/`. Back up and move that
one folder. Do not also set `AUTOPILOT_DB_PATH`, `PROJECT_DOCS_DIR` or `PORTAL_PROFILES_DIR`: each
still wins over the root and splits the state again. In Docker the image already sets it to the
mounted volume, `/app/backend/data` (DEPLOY.md §3).

Rules: ONE instance only (SQLite). Updates: `git pull && npm install
&& npx playwright install chromium && npm run smoke && systemctl restart solar` — migrations self-apply.
Confirm the restart took: the banner / `curl localhost:4000/health` → `build.label`
reads the new commit (`2026.09.24 · 0c466bb`; date version from the running code's
own git commit — see DEPLOY.md §4). A git checkout needs no `BUILD_*` env vars.
NEVER run with AUTH_ENABLED unset on a public interface.

Where the server listens (#82): with no `SERVER_HOST` it binds `127.0.0.1`, so
only this machine reaches it. Caddy on the same box proxies to `localhost:4000`
and works with that default; set `SERVER_HOST=0.0.0.0` only when something on
another machine (a load balancer, Fly's proxy, a published Docker port) must
connect directly. With `AUTH_ENABLED` off and a non-loopback `SERVER_HOST`, the
server refuses to start and says why; `ALLOW_UNAUTHENTICATED_NETWORK=1` overrides
that, and then every customer's data is open to the network without a login.

Outbound document fetches (#391): blank forms and fee schedules are downloaded
server-side, and the form-fill tool (`/api/tools/form-fill/*`, reachable with an
org API key) fetches URLs its caller chose. Every such fetch refuses private,
loopback and link-local addresses (cloud metadata included) on the URL and on
every redirect hop. Those tool routes never open the headed-browser fallback;
`DOCUMENT_FETCH_BROWSER=0` turns it off for every caller and belongs on any
server. Leave `DOCUMENT_FETCH_ALLOW_ORIGINS` unset: it exists for the test
suites' local stub servers.

### Backups — two halves, and you need both

Project state lives in **two** places: rows in SQLite, and the uploaded files
(plan sets, sealed structural letters, meter photos, split sheets) under
`PROJECT_DOCS_DIR` (default `backend/data/project-documents`). A database-only
backup restores clean-looking projects whose every document 404s, so each
snapshot does both:

- `POST /api/admin/backup` / the scheduler writes `backups/autopilot-<ts>.sqlite`
  and mirrors new document files into `backups/documents/`. The mirror is
  append-only and is deliberately NOT pruned with the rotating snapshots — a
  14-day-old snapshot restored tomorrow still needs the files it referenced.
- Each run also counts document rows whose file is missing from the live tree
  and logs `[backup] WARNING: N document row(s) point at files missing…`. That
  line means data has already been lost locally; look for the copy in
  `backups/documents/`.

`litestream.yml` replicates **only the SQLite file** — continuous DB replication,
not files. So the off-box copy still matters: nightly `restic`/`rclone` of the
whole `AUTOPILOT_STATE_DIR` (or at minimum `backups/`) to S3/R2. The backup, the
restore drill (`scripts/ops/restore-drill.ts`), preflight and the watchdog read the
same resolver as the server, so they find the database and folders under it. Restore = `litestream restore`
(or the newest snapshot) **plus** the document tree; do the files first, so the
restored rows point at something.

Env: `BACKUP_DIR`, `BACKUP_KEEP` (snapshots, default 14), `BACKUP_INTERVAL_HOURS`
(default 24), `PROJECT_DOCS_DIR`.

## Employee logins

- Log in as admin (ADMIN_EMAIL/PASSWORD) at the dashboard → session cookie.
- Give teammates logins from the dashboard: **Team** → **Add**, fill name and
  email, type a **Sign-in password** (10+ characters; Operator or Admin), Save.
  Tell them the password privately. For someone already on the team without a
  login, select them and use **Set password** in the **Sign-in** section; the
  same section resets a password and switches a login off (they are signed out
  on their next click) or back on. Everyone changes their own password under
  **Change my password** (asks for the current one). Admins only, your own org
  only, every action in the audit log with who did it. With sign-in off these
  sections say so and do nothing.
  API behind it: `GET/POST /api/staff/logins`,
  `POST /api/staff/logins/:id/password {"password"}`,
  `POST /api/staff/logins/:id/active {"active"}`,
  `POST /api/auth/password {"currentPassword","newPassword"}`.
  The older `POST /api/orgs/:id/users {"email","name","password"}` still works.
  Passwords hashed; API keys sha256 + shown once.
- Sessions are signed cookies that last up to AUTH_SESSION_HOURS, and each one
  ends early, on every device, when that person's password is changed or reset
  or their login is switched off. A self-change keeps the device it was made on
  signed in. Anyone can also press **Sign out everywhere** (Team → Change my
  password section, `POST /api/auth/logout-everywhere`) to end every session
  they have, this one included: the lost-laptop button.
- Assign projects per user (`projects.assigned_user_id`, dashboard selector).
- `/api/auth/login` / `/api/auth/logout`; everything else 401s without a
  session or `x-api-key`.

## Client-facing links (work without a login — safe to send)

- **Project status page**: dashboard → "Share status link" →
  `https://<host>/status?token=…` backed by `/api/public/status/:token`
  (revocable per project; token-scoped, read-only, no PII beyond status).
- **Review reports**: shareable read-only report links per review submission
  (`/api/public/review/...`) — what an AHJ/applicant sees from the Plan
  Review product.
- Both paths are explicitly exempted in `auth.ts` (`/api/public/`); anything
  new that clients should see belongs under that prefix.

## Recording portals after the move

The human "record this portal" capture runs on an operator's LOCAL machine
(needs a visible browser) and talks to the server API — set the server URL in
the record command the dashboard generates. Learning/staging runs headless on
the server itself.

With sign-in on (`AUTH_ENABLED=true`) the recorder needs the person's own
**recorder token** (#433):

1. In the dashboard: **Team → Recorder tokens → Make a recorder token**. It is
   shown once (the server keeps only a hash), lasts 30 days by default (at most
   90), and can be revoked there. Switching a person's login off stops their
   tokens too.
2. On the recording computer, put it in `RECORDER_TOKEN` before running the
   command (`set RECORDER_TOKEN=…` on Windows, `export RECORDER_TOKEN=…`
   elsewhere). The downloaded `record-portal.bat` asks for it. `--token` works
   too, but the shell history keeps it.
3. Behind Cloudflare Access, also set `CF_ACCESS_CLIENT_ID` and
   `CF_ACCESS_CLIENT_SECRET` to an Access **service token** (or
   `--cf-access-client-id` / `--cf-access-client-secret`).

A recorder token reaches only the recorder's four endpoints (start a recording,
read the recording project's field values, suggest bindings, save the steps),
as its person: audit rows name them. It can never stage, approve or submit a
filing, administer anything, or mint another token. With sign-in off nothing
changes and no token is needed.

## Stripe — collecting client payments (per-submission billing)

Today (no code needed):
1. Create a Stripe account → Payment Links (or Invoices) for your common
   totals, or create one ad-hoc per quote (the Payment screen shows
   "Collect from client now" = your service fee only; the permit fee is paid
   on the portal and invoiced afterwards, only when you advanced it).
2. Send the client the link; when Stripe shows it paid, click **Client paid us**
   on the project's Payment panel and paste the Stripe payment/invoice id
   into the reference field — it lands in `submission_payments.payment_reference`
   and the staging gate unlocks. Waive covers comped jobs.

### Prepaid credits through Stripe Checkout (`backend/src/stripeCredits.ts`)

Clients buy credit packages on Stripe's own page; Keelix never sees a card or bank number,
and credits are added only on Stripe's signed webhook events. Off unless `STRIPE_CHECKOUT=1`.

1. **Start in test mode.** Use the Stripe sandbox keys (`rk_test_…`/`sk_test_…`) until a
   test purchase, a refund and a test dispute have each shown up correctly on the client's
   credit balance. The owner switches to live keys, on the server, never from a chat or an
   agent session.
2. **Use a restricted key** (`rk_`), not the full secret key. It needs **Checkout Sessions:
   write** and nothing else. Put it in `STRIPE_SECRET_KEY` in the server's `.env` by hand.
3. **Webhook endpoint** in the dashboard: `https://<your host>/api/public/billing/stripe/webhook`,
   API version **2026-07-29.dahlia** (the version Keelix pins on every request,
   `STRIPE_API_VERSION` overrides), events `checkout.session.completed`,
   `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`,
   `checkout.session.expired`, `charge.refunded`, `charge.dispute.created`,
   `charge.dispute.funds_withdrawn`, `charge.dispute.funds_reinstated`,
   `charge.dispute.closed`. Its signing secret goes in `STRIPE_WEBHOOK_SECRET`.
4. **Payment methods are set in the dashboard** (Settings → Payment methods), not in code:
   Keelix sends no `payment_method_types`, so Stripe shows each payer what they qualify for.
   To offer bank debit (ACH, 0.8% capped at $5) ahead of cards, make a payment method
   configuration and name it in `STRIPE_PAYMENT_METHOD_CONFIGURATION=pmc_…`.
5. **Disputes:** an inquiry (`warning_*`) takes no credits back, since no money moves; credits
   are taken back when Stripe withdraws the funds and given back when they are reinstated or
   the dispute is won. Refunds are a person's step in the Stripe dashboard.
6. The **Go-live check** shows a red line when `STRIPE_CHECKOUT=1` is set without both keys.

Per-submission fees (`markSubmissionPaid`) are still recorded by hand as above.
