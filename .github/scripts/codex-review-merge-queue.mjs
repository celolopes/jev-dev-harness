import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { evaluateReview } from './codex-review-result.mjs';
import { baseBranchNeverChanged, readAllPages } from './codex-review-eligibility.mjs';

// Repository IDs stay stable across GitHub owner transfers and renames.
// Use the GitHub event's matching canonical name only after validating that ID.
const repositoryNamePattern = /^[a-z\d_.-]+\/[a-z\d_.-]+$/i;
const repositoryId = 1379653251;
const shaPattern = /^[a-f0-9]{40}$/;
const queueRef = /^refs\/heads\/gh-readonly-queue\/main\/pr-([1-9]\d*)-[a-f0-9]{40}$/;

function validRepository(repo, canonicalName) {
  return repo?.id === repositoryId && repo.full_name === canonicalName;
}

export function reviewTarget(event, { name, repo, ref, sha }) {
  if (typeof repo !== 'string' || !repositoryNamePattern.test(repo) || !validRepository(event?.repository, repo) || !shaPattern.test(sha)) {
    throw new Error('Unexpected repository or run commit');
  }
  let number;
  let head;
  let base;
  if (name === 'pull_request') {
    const pr = event.pull_request;
    if (!pr || pr.state !== 'open' || pr.draft || pr.base?.ref !== 'main' || !validRepository(pr.base.repo, repo)) {
      throw new Error('Only open, non-draft pull requests to main are eligible');
    }
    number = pr.number;
    head = pr.head?.sha;
    if (!shaPattern.test(head)) throw new Error('Unknown pull request head');
  } else if (name === 'merge_group') {
    const group = event.merge_group;
    const match = queueRef.exec(group?.head_ref ?? '');
    if (event.action !== 'checks_requested' || !match || group.head_ref !== ref ||
        group.base_ref !== 'refs/heads/main' || group.head_sha !== sha || !shaPattern.test(group.base_sha)) {
      throw new Error('Unknown merge group; refusing to approve');
    }
    number = Number(match[1]);
    base = group.base_sha;
  } else {
    throw new Error('Unsupported workflow event');
  }
  if (!Number.isSafeInteger(number) || number < 1) throw new Error('Invalid pull request number');
  return { number, head, base, sha };
}

export async function verifyQueueReview(event, runtime, request, options = {}) {
  const { number, head, base, sha } = reviewTarget(event, runtime);
  const { now = () => performance.now(), pause = sleep, waitMs = 360_000, log = console.log } = options;
  const prefix = '/issues/' + number;
  const loadPages = (section) => readAllPages((page, size) =>
    request(prefix + '/' + section + '?per_page=' + size + '&page=' + page)
  );
  async function checkPR(expectedHead) {
    const pr = await request('/pulls/' + number);
    if (pr.number !== number || pr.state !== 'open' || pr.draft || pr.base?.ref !== 'main' ||
        !validRepository(pr.base.repo, runtime.repo) || !shaPattern.test(pr.head?.sha) ||
        (expectedHead && pr.head.sha !== expectedHead)) {
      throw new Error('The pull request is not eligible or the reviewed head changed');
    }
    if (!baseBranchNeverChanged(await loadPages('timeline'))) {
      throw new Error('The pull request base branch changed; open a fresh PR targeting main');
    }
    if (base) {
      const current = await request('/git/ref/heads/main');
      if (current.ref !== 'refs/heads/main' || current.object?.type !== 'commit' || current.object.sha !== base) {
        throw new Error('The merge group base no longer matches main');
      }
    }
    return pr.head.sha;
  }

  const commit = await checkPR(head);
  if (base) {
    const comparison = await request('/compare/' + commit + '...' + sha + '?per_page=1');
    if (comparison.base_commit?.sha !== commit || comparison.merge_base_commit?.sha !== commit ||
        comparison.behind_by !== 0 || !['ahead', 'identical'].includes(comparison.status)) {
      throw new Error('The exact pull request head is not an ancestor of the GitHub merge group');
    }
  }

  const review = async () => evaluateReview(await loadPages('comments'), commit);
  const deadline = now() + waitMs;
  log('Waiting for official Codex Code Review for PR #' + number + ', commit ' + commit);
  do {
    const verdict = await review();
    if (verdict.state === 'failure') throw new Error(verdict.description);
    if (verdict.state === 'success') {
      await checkPR(commit);
      const final = await review();
      if (final.state !== 'success') throw new Error('The review changed during the final check');
      log('Official Codex Code Review confirmed for PR #' + number + ', commit ' + commit);
      return;
    }
    if (now() >= deadline) break;
    await pause(Math.min(10_000, Math.max(0, deadline - now())));
  } while (now() < deadline);
  throw new Error('The official Codex Code Review did not complete for the current commit before the deadline');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  if (!env.GH_TOKEN) throw new Error('A read-only GitHub token is required');
  const event = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, 'utf8'));
  await verifyQueueReview(event, {
    name: env.GITHUB_EVENT_NAME, repo: env.GITHUB_REPOSITORY, ref: env.GITHUB_REF, sha: env.GITHUB_SHA,
  }, async (path) => {
    const response = await fetch('https://api.github.com/repos/' + env.GITHUB_REPOSITORY + path, {
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: 'Bearer ' + env.GH_TOKEN,
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
    if (!response.ok) throw new Error('GitHub API verification failed with HTTP ' + response.status);
    return response.json();
  });
}
