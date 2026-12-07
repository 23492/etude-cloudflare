# etude-hosting

Self-host [Etude](https://github.com/Zibhelina/etude) for yourself and your friends on Cloudflare's free plan: the browser edition of the app plus your own Sync server, both on one Cloudflare Worker.

- **App:** Etude's browser edition, served from `/app/` as Workers Static Assets. It works offline and installs as a PWA. Each person's collection lives in their own browser.
- **Sync:** `sync-worker/` implements the subset of the etude-cloud `/v1` protocol that Etude's sync client uses, so every person's collection syncs across their devices. Data is stored in Cloudflare D1, and optionally in R2.
- **No email service needed:** the admin creates a personal invite token per person. In Etude you open Settings → Sync, enter your email and paste the invite token where the app asks for the code.

This project is not affiliated with Etude. The protocol is reconstructed from Etude's open client code and from the fake servers in its tests. A future Etude release may change the protocol, so CI pins an Etude commit and runs Etude's own cloud sync property test (3 devices, 240 rounds) against this worker before you bump it.

## Layout

| Path | What |
|---|---|
| `sync-worker/src/worker.js` | The worker: static app plus `/v1` Sync API plus `/admin` invite API |
| `sync-worker/schema.sql` | D1 schema |
| `scripts/render-wrangler.mjs` | Writes the deploy config from secrets, so no account ids live in the repo |
| `etude.ref` | The Etude release that is tested and deployed |
| `sync-worker/test/smoke.mjs` | Protocol smoke test against a running worker |
| `sync-worker/test/outbox-proxy.mjs` | Test-only proxy that lets Etude's own sync test sign in |
| `scripts/patch-etude.sh` | Points an Etude checkout at your Sync URL instead of sync.etude.study |
| `patches/*.patch` | Our own changes to the Etude app, applied by `patch-etude.sh` on every build (see below) |
| `planner.ref`, `scripts/fetch-planner.sh` | The certification planner from dsh-etude, pinned |
| `.github/workflows/ci.yml` | Builds the app, runs the smoke test and Etude's sync property test |

## Staying up to date with Etude

A daily workflow checks Etude's latest release. When there is a new one, CI builds it and runs Etude's own cloud sync property test against this worker. If that passes, the bot commits the new tag to `etude.ref` and deploys it. If it fails, the deployed version stays as it is and an issue is opened, so a protocol change in Etude never breaks your Sync.

## Own changes to the app

`scripts/patch-etude.sh` applies every `patches/*.patch` to the Etude checkout before the build, in name order. A patch that no longer applies to a new Etude release fails `build-app`, so the daily check neither bumps `etude.ref` nor deploys and opens an issue instead; the change is never dropped silently. Then rebase the patch on the new release, or delete it when Etude does the same thing itself.

- `0001-app-keys-to-card.patch`: on the study page, Enter and Space pressed while the focus is in the app (after a click in the sidebar, say) go to the card first, for cards that ask for it with a `data-etude-keys` attribute. The app handles the key itself only when the card doesn't call `preventDefault()`. In answer mode the same goes for a single 1-9 or a-i, but only to a card whose `data-etude-keys` names that key (a multiple-choice card sets `data-etude-keys="123456789abcdefghi"`), so an option can be picked after a click outside the card; in result mode 1-4 stay the app's rating keys. An empty attribute still asks for Enter and Space alone. Cards without the attribute behave exactly as before. The message format is in the patch's addition to Etude's `docs/types.md`.
- `0002-card-frame-watchdog.patch`: a card frame that doesn't start within 6 seconds (its HTML, its type's preferences or the card's start never came) is loaded again, twice at most, and then shows "Card error" with a Try again button, instead of staying empty under the card's label with Check still on. Waiting for a type's preferences stops after 2 seconds (the card then starts with none), and a frame the core answers with an error status counts as a failed load. Healthy cards load exactly as before; previews (type galleries) are left alone.
- `0003-card-frame-fast-watchdog-and-load-log.patch`: on top of 0002, a card that doesn't start is loaded again after 1 second, then after 2 and 4 more (a healthy card starts in under 0.2 s), and waiting for a type's preferences stops after 0.5 seconds; a stuck card shows within about 1.1 s and "Card error" after about 7 s instead of 18. Every load of a card also writes one line to a log kept in the browser (`localStorage` `etude-card-log`, the last 200 loads): the frame HTML asked and its status, `loaded`, preferences (or their timeout), `init` sent, `ready`, the first size, `mounted`, and for a load that didn't start the reason, whether a sync was running and whether the core still answered. Read it with `copy(etudeCardLog())` in the browser console, or with Copy load log on the Card error panel.
- `0004-card-frame-one-navigation-per-frame.patch`: on top of 0003, a card frame is put in the page only once the HTML for that load is there, with that HTML as its `srcdoc` from the start, so each frame navigates exactly once. Before, the frame went up empty and got its HTML a few milliseconds later (and a reload by the watchdog went up with the previous load's HTML, then empty, then the HTML again). With the sandboxed frame in a process of its own, as in desktop Chrome and Brave, such a quick run of `srcdoc` changes can end on the empty document: the frame never says `loaded` (try 1 in the load log), or a document that is being replaced answers and measures 0 (try 2 with `size 0`). Until the HTML is there a placeholder of the same height stands in. A served card that says `mounted` while it is 0 high no longer counts as started until it reports a height, so the watchdog loads it again and ends on "Card error" instead of leaving an empty card; the log then shows `mounted at size 0`.

## Deploy

Repository settings → Secrets and variables → Actions:

| Name | Kind | Value |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | secret | Token with Workers Scripts edit, D1 edit and (for a custom domain) Workers Routes / DNS edit |
| `CLOUDFLARE_ACCOUNT_ID` | secret | Your account id |
| `D1_DATABASE_ID` | secret | `wrangler d1 create etude-sync` |
| `SYNC_URL` | variable | `https://etude.your-domain.tld` |
| `CUSTOM_DOMAIN` | variable | `etude.your-domain.tld` (optional; without it the worker runs on workers.dev) |

Without the secrets, CI still builds and tests but skips the deploy. Then set the admin secret once: `wrangler secret put ADMIN_TOKEN --name etude-sync`, and create an invite per person:

```sh
curl -X POST https://etude.your-domain.tld/admin/invites \
  -H "authorization: Bearer $ADMIN_TOKEN" -H "content-type: application/json" \
  -d '{"email":"friend@example.com"}'
```

## Cloudflare Access (optional, recommended)

Put a self-hosted Access application in front of your domain and set two repository variables:

| Name | Value |
|---|---|
| `ACCESS_TEAM_DOMAIN` | `https://<your-team>.cloudflareaccess.com` |
| `ACCESS_AUD` | the application's audience tag (Access → Applications → your app → Additional settings) |

With both set, people sign in once through Access and the app links itself to Sync without a code: the bundled `autolink.js` asks `/v1/auth/access` for a one-time token, the worker issues it only after verifying the Access JWT (RS256 signature against your team's certs, audience, issuer and expiry), and creates the account for that email if needed. Behind Access every device token only works for the person Access says is making the request. Who may use the app is managed entirely in Access policies. Every address Access lets in gets its own account (collection, vault, blobs) at its first sign-in, so allowing a whole domain gives each colleague an empty environment of their own; `sync-worker/test/colleagues.mjs` checks that.

To let one person sign in with a second address (say a work and a personal mail) and land in the same collection, set the Worker secret `ACCESS_ALIASES` to `alias@work.tld=owner@home.tld` (several pairs separated by commas): `wrangler secret put ACCESS_ALIASES --name etude-sync`. Only exact addresses count; wildcards, bare domains and malformed pairs are ignored, and every address that is not listed keeps its own account. The alias opens the owner's account by every route (Access, admin magic link, invite), shares its AI quota, and is blocked when the owner is. Keep it a secret rather than a repository variable so the addresses stay out of the repo and the CI logs; deploys leave secrets in place. An account the alias created before it was listed stays in the database untouched.

Admin endpoints: `POST /admin/link` (one-time `#link=` magic link for an email), `POST /admin/block` (block an email and drop its devices), `GET /admin/stats`.

## AI grading proxy (optional)

Set the worker secret `AI_API_KEY` outside the repo (`wrangler secret put AI_API_KEY`, or the dashboard as type *Secret*). The app is then configured automatically to grade through `/v1/ai/chat/completions`; the worker adds the key, forces `AI_MODEL` (default `deepseek-flash`) and `AI_EFFORT` (default `high`), and caps each person at `AI_DAILY_LIMIT` answers per day (default 300). The key never reaches the browser or CI.

The proxy also adds a house style to every AI answer (grading feedback, the follow-up chat, Minimi): answer first and short, the card's terms and jargon kept literally instead of translated, no em or en dashes (also stripped from the answer), no praise, filler or invented facts. It is appended to the app's own prompt, so it works for every person and app version without touching their settings. `AI_STYLE=off` turns it off; `AI_STYLE_EXTRA` adds lines of your own.

## Certification planner

Decks built with the `etude-cert` skill ([dsh-etude](https://github.com/23492/dsh-etude), `cert/`) hold exam-style practice questions that should arrive a few days after the concept cards behind them are learned, and bring those concept cards back after a miss. Etude cannot do that by itself, so this worker does it in its cron, every 10 minutes, for every account and every such deck on the server. It decrypts the account's events with the vault key the server keeps (Sync without a password), and writes only due-date changes as ordinary sync events; it never rates a card. Settings come from each collection (the deck's learning steps, `releaseDays`, `dayStartHour`), so nothing is configured per deck or per person. Decks without practice questions are not touched.

The code lives in dsh-etude (`cert/kit/planner/src/planner.js`); `planner.ref` pins the commit and `scripts/fetch-planner.sh` copies it in at every CI run and deploy, after its tests pass. Operator routes (admin token): `GET /admin/planner` (status per account), `POST /admin/planner/run`, `POST /admin/planner/seed` (see dsh-etude `cert/references/planner.md`). Repository variables: `PLANNER=off` disables it, `PLANNER_TZ` sets the time zone (default `Europe/Amsterdam`).

## The etude-cert skill for Claude

Every deploy also serves the `etude-cert` skill (dsh-etude `cert/`, same pinned commit as the planner) at `/skills/etude-cert.zip`. Upload it in Claude Desktop or claude.ai under Settings → Capabilities → Skills (code execution on), or unzip it into `~/.claude/skills/` for Claude Code. Claude then builds a certification deck as a pack file; the learner imports it in the app (Settings → Data → Import packs) and the planner on this server takes it from there.

## Security notes

- Device and invite tokens are stored only as SHA-256 hashes.
- Every sync payload is encrypted by the Etude client before upload. Without a Sync password the server keeps the vault key (`withoutPassword: true`), so the operator could in principle decrypt it. Set a Sync password in Etude for end-to-end encryption.
- `/admin/*` requires the `ADMIN_TOKEN` secret (`wrangler secret put ADMIN_TOKEN`).

## License

AGPL-3.0, the same license as Etude.
