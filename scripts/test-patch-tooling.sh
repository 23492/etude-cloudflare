#!/usr/bin/env bash
# Self-test of the patch tooling against a real Etude checkout (CI runs it on every push and pull request):
#  1. the patches apply to etude.ref (patch-etude.sh exits 0)
#  2. a fake upstream commit that only changes a line next to one of our hunks: patch-etude.sh fails and names the
#     patch, rebase-patches.sh rebases without a conflict, and the rebased patches apply again
#  3. a fake upstream commit that changes a line our patch changes too: rebase-patches.sh reports a real conflict
#     (exit 2) and writes nothing
#  4. a moved Sync URL file and a broken patch together: patch-etude.sh reports both, not only the first
# Usage: scripts/test-patch-tooling.sh <etude-checkout at etude.ref, full history>
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
etude="$(cd "$1" && pwd)"
ref="$(tr -d ' \n' < "$here/etude.ref")"
work="$(mktemp -d)"
trap 'rm -rf "$work"; git -C "$etude" checkout -q -f "$ref"; git -C "$etude" clean -qfd; git -C "$etude" tag -d cf-test-moved cf-test-conflict >/dev/null 2>&1 || true' EXIT
g() { git -C "$etude" -c user.name=t -c user.email=t@localhost -c advice.detachedHead=false "$@"; }
fresh() { g checkout -q -f "$1"; g clean -qfd; }
fail() { echo "FAIL: $1" >&2; exit 1; }
cf=web/src/components/card-frame.tsx

echo "== 1. patches apply to $ref"
fresh "$ref"
bash "$here/scripts/patch-etude.sh" "$etude" https://etude.example.com >/dev/null || fail "patches don't apply to $ref"
echo "ok"

echo "== 2. upstream moved a line next to a hunk: the check fails, the 3-way rebase fixes it"
fresh "$ref"
# Two lines above the frame's own HTML fetch, which 0002 replaces: context of that hunk, not a line it changes.
anchor="  // sandboxed frame loaded by URL wouldn't work offline: the service worker doesn't serve it.)"
[ "$(grep -cxF "$anchor" "$etude/$cf")" = 1 ] || fail "test anchor gone from $cf; pick another"
python3 - "$etude/$cf" "$anchor" <<'PY'
import sys
path, anchor = sys.argv[1], sys.argv[2]
s = open(path).read()
open(path, "w").write(s.replace(anchor + "\n", anchor + " (Upstream reworded this line.)\n", 1))
PY
g commit -qam "test: upstream changes a context line" && g tag -f cf-test-moved >/dev/null
fresh cf-test-moved
set +e
PATCH_REPORT="$work/report" bash "$here/scripts/patch-etude.sh" "$etude" https://etude.example.com >/dev/null 2>&1; rc=$?
set -e
[ $rc -ne 0 ] || fail "patch-etude.sh passed although a patch's context changed"
grep -q '0002-card-frame-start-watchdog.patch no longer applies' "$work/report" || fail "report doesn't name the patch: $(cat "$work/report")"
echo "check failed as it should: $(cat "$work/report")"
fresh "$ref"
REBASE_REPORT="$work/rebase" bash "$here/scripts/rebase-patches.sh" "$etude" "$ref" cf-test-moved "$work/rebased" >/dev/null || fail "rebase failed: $(cat "$work/rebase")"
echo "rebase: $(cat "$work/rebase")"
fresh cf-test-moved
for p in "$work"/rebased/*.patch; do g apply --check "$p" || fail "rebased $(basename "$p") doesn't apply"; done
# The lines each patch adds and removes stay the same; only 0002's context moved.
changes() { grep -E '^[-+]' "$1" | grep -vE '^(---|\+\+\+) '; }
for p in "$here"/patches/*.patch; do
  [ "$(changes "$p")" = "$(changes "$work/rebased/$(basename "$p")")" ] || fail "rebase changed what $(basename "$p") does"
done
grep -qF "(Upstream reworded this line.)" "$work/rebased/0002-card-frame-start-watchdog.patch" || fail "0002 was not rebased onto the moved line"
echo "ok: rebased patches apply to the moved upstream"

echo "== 3. upstream changed a line our patch changes: a real conflict, nothing written"
fresh "$ref"
grep -q '^  const onField = useFieldOnScreen(iframe, props.frameKey);$' "$etude/$cf" || fail "test anchor gone from $cf; pick another"
sed -i 's|^  const onField = useFieldOnScreen(iframe, props.frameKey);$|  const onField = useFieldOnScreen(iframe, props.frameKey, true);|' "$etude/$cf"
g commit -qam "test: upstream changes a line 0002 changes" && g tag -f cf-test-conflict >/dev/null
fresh "$ref"
set +e
REBASE_REPORT="$work/rebase2" bash "$here/scripts/rebase-patches.sh" "$etude" "$ref" cf-test-conflict "$work/rebased2" >/dev/null; rc=$?
set -e
[ $rc -eq 2 ] || fail "expected a conflict (exit 2), got $rc"
grep -q "conflict in 0002-card-frame-start-watchdog.patch (files: $cf)" "$work/rebase2" || fail "conflict report: $(cat "$work/rebase2")"
[ ! -e "$work/rebased2" ] || fail "patches were written despite the conflict"
echo "ok: $(cat "$work/rebase2")"

echo "== 4. several problems at once are all reported"
fresh cf-test-moved
sed -i 's#https://sync.etude.study#https://elsewhere.example#g' "$etude/src/core/telemetry.ts"
set +e
PATCH_REPORT="$work/report3" bash "$here/scripts/patch-etude.sh" "$etude" https://etude.example.com >/dev/null 2>&1; rc=$?
set -e
[ $rc -ne 0 ] || fail "patch-etude.sh passed with two problems"
grep -q '0002-card-frame-start-watchdog.patch no longer applies' "$work/report3" || fail "patch problem missing: $(cat "$work/report3")"
grep -q 'src/core/telemetry.ts no longer mentions sync.etude.study' "$work/report3" || fail "sync URL problem missing: $(cat "$work/report3")"
grep -q 'applied' "$work/report3" && fail "report has non-problems"
echo "ok: $(wc -l < "$work/report3") problems reported together"
echo "patch tooling: all checks passed"
