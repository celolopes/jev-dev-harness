import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewTarget, verifyQueueReview } from '../scripts/codex-review-merge-queue.mjs';

const ownerRepo = 'jev-merge-queue-lab/jev-dev-harness';
const repository = { id: 1379653251, full_name: ownerRepo };
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const groupSha = 'c'.repeat(40);
const headRef = 'refs/heads/gh-readonly-queue/main/pr-22-' + base;
const pr = { number: 22, state: 'open', draft: false, head: { sha: head }, base: { ref: 'main', repo: repository } };
const group = { head_ref: headRef, base_ref: 'refs/heads/main', head_sha: groupSha, base_sha: base };
const queued = { action: 'checks_requested', repository, merge_group: group };
const runtime = { name: 'merge_group', repo: ownerRepo, ref: headRef, sha: groupSha };
const pull = { action: 'opened', repository, pull_request: pr };
const pullRuntime = { name: 'pull_request', repo: ownerRepo, ref: 'refs/pull/22/merge', sha: groupSha };

function report(sha = head, fields = {}) {
  const value = { commit_sha: sha, status: 'completed', has_any_findings: false, has_unresolved_findings: false, ...fields };
  return {
    id: 1, updated_at: '2026-12-04T18:00:00Z',
    user: { id: 199175422, login: 'chatgpt-codex-connector[bot]', type: 'Bot' },
    body: '<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ' +
      JSON.stringify({ code_review: value }) + ' -->\n',
  };
}

function fake({ comments = [report()], timeline = [], current = base, comparison, snapshots = [pr] } = {}) {
  let prReads = 0;
  return async (path) => {
    if (path === '/pulls/22') return snapshots[Math.min(prReads++, snapshots.length - 1)];
    if (path.startsWith('/issues/22/timeline?')) return timeline;
    if (path.startsWith('/issues/22/comments?')) return typeof comments === 'function' ? comments() : comments;
    if (path === '/git/ref/heads/main') return { ref: 'refs/heads/main', object: { type: 'commit', sha: current } };
    if (path === '/compare/' + head + '...' + groupSha + '?per_page=1') {
      return comparison ?? { base_commit: { sha: head }, merge_base_commit: { sha: head }, behind_by: 0, status: 'ahead' };
    }
    throw new Error('Unexpected API read: ' + path);
  };
}
const quiet = { waitMs: 0, log: () => {} };

test('accepts the exact official review in both GitHub event phases', async () => {
  await verifyQueueReview(pull, pullRuntime, fake(), quiet);
  await verifyQueueReview(queued, runtime, fake(), quiet);
});
test('rejects an unexpected repository, group, base or group SHA', () => {
  assert.throws(() => reviewTarget({ ...queued, repository: { ...repository, id: 9 } }, runtime), /Unexpected repository/);
  assert.throws(() => reviewTarget(queued, { ...runtime, ref: 'refs/heads/main' }), /Unknown merge group/);
  assert.throws(() => reviewTarget(queued, { ...runtime, sha: base }), /Unknown merge group/);
  assert.throws(() => reviewTarget({ ...queued, merge_group: { ...group, base_ref: 'refs/heads/develop' } }, runtime), /Unknown merge group/);
});
test('fails when the base changed or GitHub main moved', async () => {
  for (const event of ['base_ref_changed', 'automatic_base_change_succeeded']) {
    await assert.rejects(verifyQueueReview(queued, runtime, fake({ timeline: [{ event }] }), quiet), /base branch changed/);
  }
  await assert.rejects(verifyQueueReview(queued, runtime, fake({ current: groupSha }), quiet), /no longer matches main/);
});
test('rejects when group ancestry cannot prove the exact reviewed commit', async () => {
  await assert.rejects(verifyQueueReview(queued, runtime, fake({ comparison: { merge_base_commit: { sha: base } } }), quiet), /not an ancestor/);
});
test('does not pass without the official verdict for the current commit', async () => {
  for (const comments of [[], [report(base)], [report(head, { status: 'running' })]]) {
    await assert.rejects(verifyQueueReview(queued, runtime, fake({ comments }), quiet), /did not complete/);
  }
  await assert.rejects(verifyQueueReview(queued, runtime, fake({ comments: [report(head, { has_any_findings: true })] }), quiet), /findings/);
});
test('waits for a clean review and rechecks pull request evidence before passing', async () => {
  let ticks = 0;
  let reads = 0;
  await verifyQueueReview(queued, runtime, fake({ comments: () => ++reads === 1 ? [] : [report()] }), {
    now: () => ticks, pause: (ms) => { ticks += ms; }, waitMs: 15_000, log: () => {},
  });
  assert.equal(reads, 3);
  await assert.rejects(verifyQueueReview(queued, runtime, fake({ snapshots: [pr, { ...pr, head: { sha: groupSha } }] }), quiet), /head changed/);
});

test('validates the stable JEV repository ID on transfer, not a pilot or lookalike', async () => {
  const former = 'celolopes/jev-dev-harness';
  const sameRepo = { ...repository, full_name: former };
  const oldSnapshot = { ...pr, base: { ...pr.base, repo: sameRepo } };
  await verifyQueueReview({ ...pull, repository: sameRepo, pull_request: oldSnapshot },
    { ...pullRuntime, repo: former }, fake({ snapshots: [oldSnapshot] }), quiet);
  const pilot = { id: 1483768471, full_name: 'jev-merge-queue-lab/queue-pilot' };
  assert.throws(() => reviewTarget({ ...queued, repository: pilot }, { ...runtime, repo: pilot.full_name }), /Unexpected repository/);
  assert.throws(() => reviewTarget(queued, { ...runtime, repo: former }), /Unexpected repository/);
});
