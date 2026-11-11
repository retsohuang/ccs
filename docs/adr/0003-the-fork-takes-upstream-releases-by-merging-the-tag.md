# The fork takes upstream releases by merging the tag

The fork merges each upstream stable tag into `main` instead of rebasing its commits onto it, so `main` is never force-pushed and every released `-retso.N` tag stays in `main`'s history. The cost is that the Upstream Watch must test a merge instead of a cherry-pick replay, and a fork feature upstream now carries is dropped with a `git revert` rather than by leaving its commits out.
