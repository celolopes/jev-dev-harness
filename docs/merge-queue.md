# Merge queue

Pull requests targeting `main` enter the merge queue through **Merge when ready**. The queue validates one pull request at a time.

Before merging, GitHub requires both **Build, typecheck, tests & offline lint** and **JEV Queue / Independent Codex Review** to pass on the commit created by the queue. A pending or failed check leaves the change unmerged.
