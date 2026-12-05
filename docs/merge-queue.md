# Merge queue

Pull requests targeting `main` enter the merge queue through **Merge when ready**. The queue validates one pull request at a time.

Before merging, GitHub requires both **Build, typecheck, tests & offline lint** and **JEV Queue / Independent Codex Review** to pass on the commit created by the queue. A pending or failed check leaves the change unmerged.

## Open and request the queue in one command

For new PRs opened by the JEV maintainer (`celolopes`) in this repository, push
the topic branch first, then run:

```sh
jev-dev pr create --head feat/my-change --title "Describe the change" --body "What changed and how it was tested"
```

The command uses the existing GitHub CLI login and opens the PR against `main`.
It only requests the queue if GitHub reports the protected queue and both
required checks from their expected integrations. It never bypasses checks,
pushes branches, or queues an existing PR. For a draft, add `--draft`; it will
not be queued, including when you later mark it ready. Opening PRs through
GitHub or another command still leaves the queue choice to the author.

If the PR opens but the queue request isn't confirmed, the command prints the
PR link. Check that PR before retrying; do not rerun creation to enqueue it.
