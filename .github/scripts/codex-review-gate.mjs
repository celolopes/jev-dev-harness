import { readFile } from 'node:fs/promises';
import { evaluateReview, isPullRequestReviewEvent } from './codex-review-result.mjs';
import { baseBranchNeverChanged, includesCurrentMain, readAllPages } from './codex-review-eligibility.mjs';

const repo = 'celolopes/jev-dev-harness';
const context = 'Codex Code Review / current commit';
const botId = 199175422;
const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'));
const name = process.env.GITHUB_EVENT_NAME;
if (process.env.GITHUB_REPOSITORY !== repo || process.env.GITHUB_REF !== 'refs/heads/main') process.exit(0);
let number;
if (name === 'pull_request_target' && isPullRequestReviewEvent(event)) number = event.number;
if (name === 'issue_comment' && event.issue?.pull_request && event.comment?.user?.id === botId) {
  number = event.issue.number;
}
if (name === 'workflow_dispatch' && /^[1-9]\d*$/.test(event.inputs?.pull_request ?? '')) {
  number = Number(event.inputs.pull_request);
}
if (!Number.isSafeInteger(number) || number < 1) process.exit(0);
const { GH_TOKEN, JEV_REVIEW_APP_TOKEN } = process.env;
if (!GH_TOKEN || !JEV_REVIEW_APP_TOKEN) throw new Error('Read and dedicated publisher tokens are required');

async function request(path, data) {
  const res = await fetch('https://api.github.com/repos/' + repo + path, {
    method: data ? 'POST' : 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + (data ? JEV_REVIEW_APP_TOKEN : GH_TOKEN),
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
    },
    body: data ? JSON.stringify(data) : undefined,
  });
  if (!res.ok) throw new Error('GitHub API request failed with HTTP ' + res.status);
  return res.json();
}

const getPR = () => request('/pulls/' + number);
const pr = await getPR();
const onMain = (p) => p.state === 'open' && p.base?.ref === 'main' && p.base?.repo?.full_name === repo;
if (!onMain(pr)) process.exit(0);
const sha = pr.head?.sha;
if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Unexpected pull request HEAD');
const report = (verdict) => request('/statuses/' + sha, {
  context,
  ...verdict,
  target_url: 'https://github.com/' + repo + '/actions/runs/' + process.env.GITHUB_RUN_ID,
});
await report({ state: 'pending', description: 'Checking official Codex Code Review for this commit' });
if (pr.draft) process.exit(0);
const issue = '/issues/' + number;
const timeline = () => readAllPages((page, size) =>
  request(issue + '/timeline?per_page=' + size + '&page=' + page)
);
const targetChanged = { state: 'failure', description: 'Base branch changed; open a fresh PR targeting main' };
if (!baseBranchNeverChanged(await timeline())) {
  await report(targetChanged);
  process.exit(0);
}

const getMain = async () => {
  const ref = await request('/git/ref/heads/main');
  if (ref?.ref !== 'refs/heads/main' || ref.object?.type !== 'commit' ||
      typeof ref.object.sha !== 'string' || !/^[a-f0-9]{40}$/.test(ref.object.sha)) {
    throw new Error('Unable to verify the current main SHA; leaving the status pending');
  }
  return ref.object.sha;
};
const main = await getMain();
if (pr.base?.sha !== main) process.exit(0);
const comparison = await request('/compare/' + main + '...' + sha + '?per_page=1');
if (!includesCurrentMain(comparison, main)) {
  await report({ state: 'pending', description: 'Update this PR with the current main before review' });
  process.exit(0);
}

const comments = await readAllPages((page, size) =>
  request(issue + '/comments?per_page=' + size + '&page=' + page)
);
const result = evaluateReview(comments, sha);
const latest = await getPR();
if (!onMain(latest) || latest.draft || latest.head?.sha !== sha || latest.base?.sha !== main) process.exit(0);
if (result.state === 'success') {
  if (!baseBranchNeverChanged(await timeline())) {
    await report(targetChanged);
    process.exit(0);
  }
  if (await getMain() !== main) process.exit(0);
}
await report(result);
console.log(result.state + ': ' + result.description);
