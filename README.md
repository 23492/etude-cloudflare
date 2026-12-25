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
| `scripts/patch-etude.sh` | Prepares an Etude checkout: our modules, our hooks, your Sync URL instead of sync.etude.study |
| `overlay/` | Our own changes to the Etude app as modules of their own, copied into the checkout at the same paths (see below) |
| `patches/*.patch` | The small hooks that call those modules from Etude's own files, applied by `patch-etude.sh` on every build |
| `scripts/rebase-patches.sh`, `scripts/test-patch-tooling.sh` | 3-way rebase of the patches onto a new Etude release, and its self-test |
| `scripts/dsh-etude-check.mjs` | Checks whether dsh-etude (the agent tool) can move to an Etude release |
| `planner.ref`, `scripts/fetch-planner.sh` | The certification planner from dsh-etude, pinned |
| `.github/workflows/ci.yml` | Builds the app, runs the smoke test and Etude's sync property test |

## Staying up to date with Etude

A daily workflow checks Etude's latest release. When there is a new one, CI builds it and runs Etude's own cloud sync property test against this worker. If that passes, the bot commits the new tag to `etude.ref` and deploys it. If it fails, the deployed version stays as it is and an issue is opened, so a protocol change in Etude never breaks your Sync.

When only our patches no longer apply (Etude changed lines next to them), the `patches` job rebases them with git's 3-way merge from the pinned release (`scripts/rebase-patches.sh`). If that goes through without a conflict, it pushes the rebased patches with the new `etude.ref` on a branch `etude-update/<tag>`, opens a pull request and runs CI on that branch; merge it once that run is green. A pull request opened by a workflow needs Settings → Actions → General → "Allow GitHub Actions to create and approve pull requests"; without it, the issue links to the branch so you open the pull request with one click. A real conflict (Etude changed a line a patch changes) ends in the issue, with the patch and the files. The issue lists every problem at once: each patch that doesn't apply, a Sync URL file that moved, an Etude module our overlay imports that is gone.

The `dsh-etude` job checks the same release for [dsh-etude](https://github.com/23492/dsh-etude), the agent tool that runs the Etude CLI and pins its own Etude version: it installs the release with dsh-etude's own `ensureRuntime`, scans the CLI's imports for packages or files the runtime lacks, and runs every new command through dsh-etude's policy. What it finds goes into an issue of its own ("dsh-etude needs work for Etude <tag>"); it doesn't hold back the deploy here.

## Own changes to the app

Our changes live in `overlay/` as modules of their own (`web/src/etude-cf/`, `runtime/etude-cf-keys.js`, `test/etude-cf-access-session.test.ts`), names Etude doesn't use. `scripts/patch-etude.sh` copies them into the Etude checkout before the build and then applies `patches/*.patch`, which only add the calls into those modules from Etude's own files: 57 changed lines in all. The patches don't overlap, so they apply in any order and one that breaks doesn't take the other with it. Anything that no longer fits (a patch that doesn't apply, an overlay file Etude now has itself, an Etude module the overlay imports that is gone) fails `build-app` with all problems listed, so the daily check neither bumps `etude.ref` nor deploys; the change is never dropped silently. CI also type-checks the overlay and the files the patches change. To rebase by hand: `scripts/rebase-patches.sh <etude clone> <old tag> <new tag>`; delete a patch and its module when Etude does the same thing itself.

- `0001-app-keys-to-card.patch` with `web/src/etude-cf/app-keys.ts` and `runtime/etude-cf-keys.js`: on the study page, Enter and Space pressed while the focus is in the app (after a click in the sidebar, say) go to the card first, for cards that ask for it with a `data-etude-keys` attribute. The app handles the key itself only when the card doesn't call `preventDefault()`. In answer mode the same goes for a single 1-9 or a-i, but only to a card whose `data-etude-keys` names that key (a multiple-choice card sets `data-etude-keys="123456789abcdefghi"`), so an option can be picked after a click outside the card; in result mode 1-4 stay the app's rating keys. An empty attribute still asks for Enter and Space alone. Cards without the attribute behave exactly as before. The hooks: one line each in `runtime.js` (skip an offered key, answer the `key` message), the frame handle's `key` and the `key-result` message in `card-frame.tsx`, and one call in the study page's keydown handler.
- `0002-card-frame-start-watchdog.patch` with `web/src/etude-cf/card-start.tsx` and `sync-state.ts`: a served card frame that doesn't start is loaded again after 1 second, then after 2 and 4 more (a healthy card starts in under 0.2 s), and then shows "Card error" with Try again and Copy load log, instead of staying empty under the card's label with Check still on. Waiting for a type's preferences stops after 0.5 seconds (the card then starts with none). With no server (the core in the tab), a frame is put in the page only once the HTML for that load is there, with that HTML as its `srcdoc` from the start, so each frame navigates exactly once; before, a quick run of `srcdoc` changes could end on the empty document in a sandboxed frame with a process of its own (desktop Chrome, Brave). The first load of a frame takes its HTML through Etude's own frame HTML cache (since v3.10.2), so a card of a type seen before still shows on the first paint; a load again asks the core itself, and there an error status from the core counts as a failed load. A served card that says `mounted` while it is 0 high counts as started only once it reports a height. Every load writes one line to a log kept in the browser (`localStorage` `etude-card-log`, the last 200 loads): the frame HTML asked and its status, `loaded`, preferences (or their timeout), `ready`, the first size, `mounted`, and for a load that didn't start the reason, whether an automatic sync was running and whether the core still answered. Read it with `copy(etudeCardLog())` in the browser console. Previews (type galleries) are left alone. The hooks in `card-frame.tsx` replace the frame's own HTML fetch (handing the watchdog Etude's cache instead) and add the watchdog's key, message filter and error panel; `sync.ts` counts its automatic sync request for the log.
- `0003-sync-signin-notice.patch` with `web/src/etude-cf/sync-signin-banner.tsx` (and `.css`) and `access-session.ts`: a large "Sign in to sync" notice (Dutch: "Log in om te syncen") when the Cloudflare Access session has expired. The app comes from the service worker's cache, so it still opens; but Access then answers every `/v1` request with a redirect to its login, the browser turns that into a CORS error, and Etude's sync client treats it as offline and shows nothing, so progress silently stays on the device. The app now asks Access itself: `GET /v1/server` with `redirect: "manual"` and `X-Requested-With: XMLHttpRequest` (on load, on focus, when back online, after a sync status at most every 10 seconds, and every minute while visible), and an opaque redirect or a 401 means the session expired; a request that gets no answer at all counts as offline and shows nothing. Only Sync on the app's own origin is checked. The notice sits in the page flow above the screen, so it never covers the card or the answer buttons; screens that fill the viewport give up its height (`--sync-signin-h`), so the answer buttons stay on screen. It slides in and then pulses calmly (no movement under `prefers-reduced-motion`), never takes focus and has no key handlers, so 1-4 and Enter keep going to the card. A click goes top-level to `/`, outside the service worker's `/app/` scope, so Access shows its login and sends the browser back to `/`, which the worker forwards to the app; the next check then hides the notice and syncs right away. Its two strings live in the module (Dutch for `nl`, English otherwise), so no locale file is patched. The hooks: the import and two renders in `App.tsx` (above the full-screen study screen and at the top of `<main>`, not on `/embed`). The check's logic has a test, `test/etude-cf-access-session.test.ts`, which `build-app` runs.

### Keys for cards (`data-etude-keys`)

For card type authors; this used to be our addition to Etude's `docs/types.md`. Keys pressed while the focus is in the app rather than in the card (after a click in the sidebar or on the page) normally stay with the app. A card that wants Enter and Space in that case puts `data-etude-keys` on any element (`<div class="lesson" data-etude-keys>`). In answer and result mode, when the target in the app isn't a field, button, link or dialog, the app then sends the frame `{etude: 1, type: "key", req, key, shift, alt, ctrl, meta}` (`key` is `"Enter"` or `" "`). The runtime dispatches a `keydown` with those modifiers on the card's focused element, or on `body` when nothing or a field has the focus (a half-typed answer is never submitted this way), and answers `{etude: 1, type: "key-result", req, handled}`, where `handled` says whether a handler called `preventDefault()`. Only when it didn't (or no answer comes within 200 ms) does the app act on the key as before. The event is synthetic (`isTrusted` is false), so it doesn't press a focused button or toggle a `<details>`: a handler that wants that does it itself. It isn't forwarded back to the app. Cards without `data-etude-keys` are never offered these keys.

In answer mode only (in result mode 1-4 rate the card), a single `1`-`9` or `a`-`i` without Ctrl, Cmd or Alt is offered the same way, as `key` `"1"` … `"i"` (`"A"` with Shift or Caps Lock), but only to a card where an element with `data-etude-keys` names that key, in either case: a multiple-choice card puts `data-etude-keys="123456789abcdefghi"` on its options. An empty `data-etude-keys` still asks for Enter and Space alone. Such a key is dispatched on the card's focused element like Enter, so a handler on `window` sees it; when the card doesn't call `preventDefault()` the app does what it did before (nothing, in answer mode). With the focus in the card the key reaches the card's own handlers directly and isn't offered again.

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
