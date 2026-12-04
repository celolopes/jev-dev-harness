# Codex Code Review and auto-merge

The main branch can require the GitHub Actions commit status **Codex Code Review / current commit**, in addition to Jev CI. The workflow reads the official Codex bot summary and only publishes success for a completed, explicitly clean **Code Review** on the full current commit SHA. Missing, outdated, unrecognized, or in-progress reviews remain pending. Any Code Review finding blocks the check. This check does not certify the independent Codex Security Review. Reactions and manually written comments cannot clear it.

The gate uses the trusted main workflow and does not execute pull request code with its status-writing token. The summary format is a compatibility adapter for observed Codex output; if Codex changes that format, the gate stops allowing merges until the adapter is updated. The workflow can also be run manually from main with the PR number.

Rollout: first run the workflow on a test PR and confirm that the status is tied to the intended commit and originated from GitHub Actions. Only then require it in the GitHub ruleset. Repository auto-merge can then be enabled separately; opt in on the PRs you want GitHub to merge after both requirements pass.
