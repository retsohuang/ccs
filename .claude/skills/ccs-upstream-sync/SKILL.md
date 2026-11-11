---
name: ccs-upstream-sync
description: >-
  Run an Upstream sync of Retso's ccs fork (github retsohuang/ccs, a fork of
  kaitranntt/ccs): merge upstream's newest stable release tag into the fork's
  main, resolve the conflicts, run bun run validate, show every resolution in one
  review question, then hand off to /ccs-fork-release. Use this whenever Retso says
  "sync upstream", "take the new upstream release", "merge upstream", "update the
  fork to v8.x", "upstream-sync", or types /ccs-upstream-sync, and when an Upstream
  Watch report says a newer stable tag exists. Never rebases and never force-pushes.
  Not for cutting a release of work already on main (that is /ccs-fork-release).
---

# ccs-upstream-sync

An Upstream sync moves the fork onto upstream's newest stable release by merging that
release's tag into local `main` (ADR-0003). It never rebases and never force-pushes, so
every released `-retso.N` tag stays in `main`'s history. The Upstream Watch runs the same
test merge weekly (`.github/upstream-watch/watch.sh`), so its report predicts what this
skill hits.

The skill takes no argument. Every push waits for Retso's answer to the review question
in step 6; nothing is pushed before it.

Run every command from the checkout the session is in (`git rev-parse --show-toplevel`).

Each Bash call starts a fresh shell, so `START`, `TAG`, `BASE` and `MERGE` below do not
carry over between calls. Note each value when you compute it and write it into later
commands as a literal.

## 1. Sync preconditions

Refuse to start, naming the failed check, unless all of these hold:

```bash
git status --short                      # empty: the working tree is clean
git branch --show-current               # main
git remote get-url origin               # retsohuang/ccs, over ssh or https
git fetch origin main
git rev-list --count main..origin/main  # 0: local main is not behind origin/main
git fetch --no-tags "https://github.com/kaitranntt/ccs.git" '+refs/tags/*:refs/tags/*'
```

Local commits ahead of `origin/main` are fine: unpushed fork work is synced along with the
tag. A wrong `origin` means this is not the fork, so merging here would put upstream's
release into the wrong history.

Record where `main` is now; abort returns to it:

```bash
START=$(git rev-parse HEAD)
```

## 2. Resolve the tag

Use the same rule as the Upstream Watch: upstream's latest GitHub release.

```bash
TAG=$(gh release view --repo kaitranntt/ccs --json tagName --jq .tagName)
VERSION=$(node -p "require('./package.json').version")
BASE=${VERSION%-retso.*}
```

- `TAG` must look like `vX.Y.Z`. Anything else (a prerelease, an odd name): stop and report it.
- `TAG` must be newer than the fork's base `v$BASE` (compare with `sort -V`). If it is
  not, say there is no newer stable release and stop.
- `git rev-parse -q --verify "refs/tags/$TAG^{commit}"` must succeed after the fetch.

When several stable tags are newer than the base, merge only the newest. The tags in
between are neither merged nor released.

## 3. Merge

```bash
git merge --no-commit --no-ff "$TAG"
```

The merge stays uncommitted while conflicts are resolved and the fork-feature questions
are asked. The commit uses git's default message: `git commit --no-edit`. Never pass `-m`;
the `commit-msg` commitlint hook accepts the default message.

## 4. Conflict resolution

List the conflicts with `git diff --name-only --diff-filter=U`.

- `docs/reports/hardening-inventory.json` and `docs/reports/hardening-inventory.md` are
  never merged by hand: run `bun run report:hardening` and `git add` both files.
- Resolve every other conflict yourself, keeping what upstream changed and what the
  fork's features (the README's list of fork differences) add, then `git add` each
  resolved file. For `package.json`, take upstream's `version` value (step 7).
- Check that nothing is left half-resolved: `git diff --name-only --diff-filter=U` prints
  nothing and `git diff --cached --check` reports no conflict marker.
- Then `bun install` (the merge may bring new dependencies) and `bun run validate`. If
  `bun install` changed a tracked file such as `bun.lock`, `git add` it so it goes into the
  merge commit, and list it in the review question.

Keep, for the review question: each conflicted file with a one-line statement of how you
resolved it, and the validate result. If validate fails, say so there; do not hide it or
loop on fixes without telling Retso.

## 5. Fork features upstream now carries

`.github/upstream-watch/checks.tsv` has one row per fork feature: name, file, pattern,
fork commit subjects (separated by ` | `), with tabs between the four columns. A feature is
carried by upstream when the tag's version of the file contains the pattern:

```bash
git grep -q -F -e "$pattern" "$TAG" -- "$file"
```

For each carried feature, ask Retso (AskUserQuestion) whether to drop the fork's version.
Name the feature, the file and the pattern that upstream now has, and the options, each
in plain words: drop (revert the fork's own commits for this feature and remove its
entries from `checks.tsv` and the README) or keep (leave the fork's version as it is).
This comes before the review question. Kept features change nothing. If none is carried,
skip to step 6.

Dropping needs the merge as a commit, so when at least one feature is dropped:

1. Check the version (step 7), then `git commit --no-edit`, then `MERGE=$(git rev-parse HEAD)`.
2. `git revert --no-edit` the feature's fork commits, newest first. Find each by its exact
   subject among `v$BASE..$START` (`git log --format='%H %s' "v$BASE..$START"`). If a
   subject matches no commit, or a revert conflicts, `git revert --abort`, undo as in
   step 5.3, and ask Retso whether to keep the feature or drop it by hand.
3. Check that the reverts deleted no line the upstream tag has. When the fork and upstream
   added the same line, the merge keeps one copy and the revert deletes it, which would
   remove upstream's own code. For every file the reverts touched (lines with no letter or
   digit, such as blank lines and a lone `}`, are skipped: nearly every file has one, so
   they would always count as a hit):

   ```bash
   git diff --name-only "$MERGE" HEAD | while IFS= read -r f; do
     git diff -U0 --no-color "$MERGE" HEAD -- "$f" | sed -n '/^@@/,$p' | grep '^-' | cut -c2- |
       grep '[[:alnum:]]' | while IFS= read -r line; do
         git show "$TAG:$f" 2>/dev/null | grep -Fxq -- "$line" && echo "HIT $f: $line"
       done
   done
   ```

   Any `HIT` line means the revert is unsafe. Undo the reverts (they are still local):
   `git reset --hard "$MERGE"`. Ask Retso whether to keep the fork feature or drop it by
   hand, and treat that feature as kept unless he says to drop it by hand.
4. One commit deleting the feature's row from `.github/upstream-watch/checks.tsv` and its
   entry from the README's list of fork differences, for example
   `chore(fork): drop <feature name>, now carried by upstream`.
5. Run `bun run validate` again; it must run again whenever any revert was made.

## 6. The single review question

Ask one AskUserQuestion that stands alone. It lists each conflicted file with its
resolution, any dropped fork features, and the `bun run validate` result (passed, or failed
with the failing step). Options, each described in plain words in the question:

- commit and push: commit the merge on local `main`, then push `main` to `origin`
- commit only: commit the merge on local `main` and push nothing
- abort: undo the merge so `main` is back where it was

Nothing is committed or pushed before the answer, except the merge and drop commits that
step 5 needed, which stay local.

- **abort**: if the merge is still uncommitted, `git merge --abort`. If step 5 already
  committed, `git reset --hard <START>` with the literal SHA from step 1. Either way `main`
  is back where it was; say so.
- **commit only / commit and push**: commit the merge if it is not committed yet
  (`git commit --no-edit`), together with any drop commits already made.

## 7. Version after a sync

The merge takes upstream's `version` from `package.json`, for example `8.11.0`. Before the
merge is committed (step 5.1, or step 6 when nothing was dropped), check
`node -p "require('./package.json').version"` equals `${TAG#v}`; if a conflict left a
`-retso.N` value, set it to upstream's and `git add package.json`. `/ccs-fork-release` then maps
`8.11.0` to `8.11.0-retso.1`. Do not bump the version yourself.

## 8. Handoff to release

- **commit and push**: `git push origin main`. The remote and branch are named; never
  `--force`, never a bare `git push`. The answer in step 6 is the approval for this one
  push; any later push, including a retry after a failure, asks again. Pushing `main` runs
  `.husky/pre-push`, which enforces full CI parity: if it fails, the merge commit stays
  local, report the failing gate and stop. After a successful push, call
  `/ccs-fork-release`.
- **commit only**: stop after the commit. Say that `/ccs-fork-release` (or the
  `fork-release` stage at `/sdd-finish`) releases later and that nothing was pushed.
