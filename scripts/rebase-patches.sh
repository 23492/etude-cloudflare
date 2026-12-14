#!/usr/bin/env bash
# Rebases patches/*.patch from one Etude version to another with git's 3-way merge, the way a person would by hand:
# commit each patch on <old-ref>, `git rebase <new-ref>`, and write each rebased commit back as its patch. A patch
# whose context only moved (lines around it changed, not the lines it changes) comes through on its own; a real
# conflict stops it, and nothing is written.
# Exit 0: rebased, the patches were written to <out-dir>. Exit 2: a real conflict (or a patch Etude made empty);
# the report says which patch and which files. Exit 1: anything else (a ref missing, a patch not applying to <old-ref>).
# With REBASE_REPORT=<file>, the report also goes there.
# Usage: scripts/rebase-patches.sh <etude-checkout with both refs> <old-ref> <new-ref> [out-dir (default patches/)]
set -uo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
etude="$1"; old="$2"; new="$3"; out="${4:-$here/patches}"
report() { echo "$1"; [ -z "${REBASE_REPORT:-}" ] || echo "$1" >> "$REBASE_REPORT"; }
[ -z "${REBASE_REPORT:-}" ] || : > "$REBASE_REPORT"
g() { git -C "$etude" -c user.name=etude-cloudflare -c user.email=etude-cloudflare@localhost -c advice.detachedHead=false "$@"; }

mapfile -t patches < <(ls "$here"/patches/*.patch 2>/dev/null | sort)
[ ${#patches[@]} -gt 0 ] || { report "no patches to rebase"; exit 1; }
g rev-parse -q --verify "$old^{commit}" >/dev/null || { report "rebase: $old is not in $etude"; exit 1; }
g rev-parse -q --verify "$new^{commit}" >/dev/null || { report "rebase: $new is not in $etude"; exit 1; }
g status --porcelain | grep -q . && { report "rebase: $etude has local changes; use a clean checkout"; exit 1; }
start="$(g rev-parse HEAD)"
branch="etude-cf-rebase-$$"
cleanup() { g rebase --abort >/dev/null 2>&1; g checkout -q -f "$start"; g branch -q -D "$branch" >/dev/null 2>&1; }
trap cleanup EXIT

g checkout -q -B "$branch" "$old" || exit 1
for p in "${patches[@]}"; do
  if ! g apply --index "$p" 2>/dev/null; then report "rebase: $(basename "$p") doesn't apply to $old either; rebase it by hand"; exit 1; fi
  g commit -q -m "$(basename "$p")" || exit 1
done

if ! g rebase -q "$new" >/dev/null 2>&1; then
  stopped="$(g log -1 --format=%s REBASE_HEAD 2>/dev/null || echo '?')"
  conflicts="$(g diff --name-only --diff-filter=U | paste -sd ' ' -)"
  report "rebase onto $new: real conflict in $stopped (files: ${conflicts:-?}); rebase it by hand"
  exit 2
fi
n="$(g rev-list --count "$new..HEAD")"
if [ "$n" != "${#patches[@]}" ]; then
  report "rebase onto $new: $(( ${#patches[@]} - n )) patch(es) became empty (Etude may do the same itself now); check by hand"
  exit 2
fi
mkdir -p "$out"
i=${#patches[@]}
for p in "${patches[@]}"; do
  i=$((i - 1))
  g diff "HEAD~$((i + 1))" "HEAD~$i" > "$out/$(basename "$p")"
done
report "rebased ${#patches[@]} patch(es) from $old onto $new without conflicts"
exit 0
