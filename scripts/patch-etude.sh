#!/usr/bin/env bash
# Prepares an Etude checkout for this deployment:
#  1. copies overlay/ into it: our own modules (web/src/etude-cf/, runtime/etude-cf-keys.js), at the same paths
#  2. applies our hooks into Etude's own files, patches/*.patch, in name order
#  3. points the Sync/account default at our own server instead of sync.etude.study
#  4. adds app-addon/autolink.js (automatic Sync sign-in via Cloudflare Access or a #link= magic link)
# Every step is checked and every problem is reported, not only the first: a patch that doesn't apply, an overlay
# file Etude now has itself, a module our overlay imports that Etude no longer has, a Sync URL file that moved.
# Any of those fails the script (exit 1), so a scheduled Etude bump stops (no bump, no deploy, an issue) instead of
# dropping a change. With PATCH_REPORT=<file>, the problems are also written there, one per line, for the issue.
# Usage: scripts/patch-etude.sh <etude-checkout> <sync-url>
set -uo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
dir="$1"; url="${2%/}"
cd "$dir" || exit 1
problems=()
problem() { problems+=("$1"); echo "PROBLEM: $1" >&2; }

# 1. Overlay. Our files have names Etude doesn't use (etude-cf); if Etude ever adds one, ours would overwrite it.
while IFS= read -r -d '' f; do
  rel="${f#"$here"/overlay/}"
  if [ -e "$rel" ]; then problem "overlay/$rel: Etude now has a file at $rel itself; rename ours."; continue; fi
  mkdir -p "$(dirname "$rel")" && cp "$f" "$rel"
done < <(find "$here/overlay" -type f -print0 | sort -z)
# The Etude modules our overlay imports ("@/x" is web/src/x). The build would fail on a missing one too, but later
# and one at a time.
while IFS= read -r mod; do
  base="web/src/${mod#@/}"
  found=""; for c in "$base".ts "$base".tsx "$base"/index.ts "$base"/index.tsx; do [ -f "$c" ] && found=1; done
  [ -n "$found" ] || problem "overlay imports $mod, which this Etude version doesn't have."
done < <(grep -rhoE "(from|module) \"@/[^\"]+\"" "$here/overlay" | sed -E 's/^(from|module) "([^"]+)"/\2/' | sort -u)

# 2. Hooks. Each patch is checked on its own and the run goes on after a failure, so one report lists them all.
# The patches don't overlap, so they apply in any order; a failure in one doesn't cascade into the next.
for p in "$here"/patches/*.patch; do
  [ -e "$p" ] || continue
  name="patches/$(basename "$p")"
  if out=$(git apply --check "$p" 2>&1); then
    git apply "$p" && echo "applied $name"
  else
    problem "$name no longer applies: $(echo "$out" | grep -E '^error:' | sed 's/^error: //' | paste -sd ';' -)"
  fi
done

# 3. Sync URL. (web/src/components/onboarding.tsx left this list with Etude v3.8.24, which removed that onboarding;
# the new one names no Sync server. Etude v3.9.1 split web/src/components/settings-sync.tsx; its default server moved to
# web/src/components/sync/flow.ts.)
files=(src/core/account.ts src/core/telemetry.ts web/src/components/sync/flow.ts web/src/components/settings-account.tsx)
for f in "${files[@]}"; do
  if [ ! -f "$f" ]; then problem "sync URL target $f no longer exists."; continue; fi
  if ! grep -q 'https://sync.etude.study' "$f"; then problem "sync URL target moved: $f no longer mentions sync.etude.study."; continue; fi
  sed -i "s#https://sync.etude.study#${url}#g; s#Leave empty for sync.etude.study#Leave empty for ${url}#g" "$f"
done

# 4. autolink: copied into the public dir (served as <base>/autolink.js) and loaded after the app module.
html=src/browser/index.html
if [ -d web/public ]; then cp "$here/app-addon/autolink.js" web/public/autolink.js; else problem "web/public no longer exists (autolink.js goes there)."; fi
if grep -q 'type="module" src="./app-main.ts"' "$html" 2>/dev/null; then
  grep -q 'autolink.js' "$html" || sed -i 's#\(<script type="module" src="./app-main.ts"></script>\)#\1\n    <script src="%BASE_URL%autolink.js" defer></script>#' "$html"
  grep -q 'autolink.js' "$html" || problem "autolink injection into $html failed."
else
  problem "autolink target moved: $html has no app-main.ts module script."
fi

if [ -n "${PATCH_REPORT:-}" ]; then
  : > "$PATCH_REPORT"
  [ ${#problems[@]} -eq 0 ] || printf '%s\n' "${problems[@]}" > "$PATCH_REPORT"
fi
if [ ${#problems[@]} -gt 0 ]; then
  echo "${#problems[@]} problem(s) preparing this Etude version; see above." >&2
  exit 1
fi
echo "overlay copied, patches applied, ${#files[@]} files -> $url, autolink injected"
