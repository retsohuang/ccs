#!/usr/bin/env bash
# Test-merge an upstream tag into the fork's main and print a Markdown report on stdout.
# Never commits, pushes, tags, or moves a branch. Usage: watch.sh --tag <upstream tag>
set -euo pipefail

UPSTREAM_REPO="kaitranntt/ccs"

usage() {
  echo "usage: $0 --tag <upstream tag>" >&2
  exit 2
}

TAG=""
while [ $# -gt 0 ]; do
  case "$1" in
    --tag) TAG="${2:-}"; shift 2 ;;
    *) usage ;;
  esac
done
[ -n "$TAG" ] || usage

ROOT=$(git rev-parse --show-toplevel)
CHECKS="$ROOT/.github/upstream-watch/checks.tsv"

VERSION=$(git -C "$ROOT" show main:package.json | jq -r .version)
BASE="${VERSION%-retso.*}"
git -C "$ROOT" rev-parse -q --verify "refs/tags/v$BASE^{commit}" >/dev/null \
  || { echo "base tag v$BASE not found; fetch upstream tags first" >&2; exit 1; }
git -C "$ROOT" rev-parse -q --verify "refs/tags/$TAG^{commit}" >/dev/null \
  || { echo "tag $TAG not found; fetch upstream tags first" >&2; exit 1; }

PUBLISHED=$(gh release view "$TAG" --repo "$UPSTREAM_REPO" --json publishedAt --jq .publishedAt 2>/dev/null || true)
PUBLISHED="${PUBLISHED%%T*}"
[ -n "$PUBLISHED" ] || PUBLISHED=$(git -C "$ROOT" log -1 --format=%cs "$TAG")

WT=$(mktemp -d "${TMPDIR:-/tmp}/upstream-watch.XXXXXX")
LOG=$(mktemp "${TMPDIR:-/tmp}/upstream-watch-log.XXXXXX")
cleanup() {
  git -C "$ROOT" worktree remove --force "$WT" >/dev/null 2>&1 || true
  rm -rf "$WT" "$LOG"
  git -C "$ROOT" worktree prune
}
trap cleanup EXIT

git -C "$ROOT" worktree add --detach "$WT" main >&2

wtgit() {
  git -C "$WT" -c user.name=upstream-watch -c user.email=upstream-watch@users.noreply.github.com "$@"
}

MERGE_STATUS=0
wtgit merge --no-commit --no-ff "$TAG" >"$LOG" 2>&1 || MERGE_STATUS=$?
CONFLICT_FILES=$(git -C "$WT" diff --name-only --diff-filter=U)
if [ "$MERGE_STATUS" -ne 0 ] && [ -z "$CONFLICT_FILES" ]; then
  cat "$LOG" >&2
  echo "merge of $TAG failed without conflicts" >&2
  exit 1
fi
CONFLICTS=0
CONFLICT_LINES=""
if [ -n "$CONFLICT_FILES" ]; then
  CONFLICTS=$(printf '%s\n' "$CONFLICT_FILES" | wc -l | tr -d ' ')
  CONFLICT_LINES=$(printf '%s\n' "$CONFLICT_FILES" | sed 's/.*/- `&`/')
fi

VALIDATE="not run (the merge conflicted)"
RESULT="$CONFLICTS files conflict"
if [ "$CONFLICTS" -eq 0 ]; then
  if (cd "$WT" && HUSKY=0 bun install && bun run validate) >"$LOG" 2>&1; then
    VALIDATE="passed"
    RESULT="clean merge, validate passed"
  else
    VALIDATE=$'failed — last 50 lines:\n\n```\n'"$(tail -n 50 "$LOG")"$'\n```'
    RESULT="clean merge, validate failed"
  fi
fi

CARRIED=""
if [ -f "$CHECKS" ]; then
  while IFS=$'\t' read -r dname fpath pattern subjects; do
    [ -n "$dname" ] || continue
    if git -C "$ROOT" grep -q -F -e "$pattern" "$TAG" -- "$fpath"; then
      CARRIED="$CARRIED- **$dname** — \`$fpath\` now contains \`$pattern\`. Fork commits: $subjects"$'\n'
    fi
  done <"$CHECKS"
fi

echo "## Upstream $TAG (published $PUBLISHED)"
echo
echo "**Result:** $RESULT"
echo
echo "### Merge"
echo
echo "Fork base \`v$BASE\`; test merge of \`$TAG\` into \`main\`: $CONFLICTS conflicting files."
if [ -n "$CONFLICT_LINES" ]; then
  echo
  printf '%s\n' "$CONFLICT_LINES"
fi
echo
echo "### Validate"
echo
echo "$VALIDATE"
echo
echo "### Fork features upstream now carries"
echo
if [ -n "$CARRIED" ]; then
  printf '%s' "$CARRIED"
else
  echo "None."
fi
