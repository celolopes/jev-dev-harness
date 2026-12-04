import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateReview, isPullRequestReviewEvent } from '../scripts/codex-review-result.mjs';
import { baseBranchNeverChanged, includesCurrentMain, readAllPages } from '../scripts/codex-review-eligibility.mjs';

const head = 'a'.repeat(40);
const old = 'b'.repeat(40);
const bot = { id: 199175422, login: 'chatgpt-codex-connector[bot]', type: 'Bot' };
const clear = { commit_sha: head, status: 'completed', has_any_findings: false, has_unresolved_findings: false };
const summary = (payload, extra) => ({
  id: 1, updated_at: '2026-12-04T12:00:00Z', user: bot,
  body: '<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ' +
    JSON.stringify(payload) + ' -->\n', ...extra,
});
const code = (value = clear, extra) => summary({ code_review: value }, extra);
test('accepts a clean completed Code Review from the official bot for this exact head', () => {
  assert.equal(evaluateReview([code()], head).state, 'success');
});
test('does not infer a verdict from a different user or a completion reaction', () => {
  assert.equal(evaluateReview([code(clear, { user: { ...bot, id: 10 } })], head).state, 'pending');
  assert.equal(evaluateReview([code(clear, { body: '👍 Completed' })], head).state, 'pending');
});
test('does not reuse an old commit or skip a newer in-progress official summary', () => {
  assert.equal(evaluateReview([code({ ...clear, commit_sha: old })], head).state, 'pending');
  assert.equal(evaluateReview([code(), code({ ...clear, status: 'in_progress' }, {
    id: 2, updated_at: '2026-12-04T12:01:00Z',
  })], head).state, 'pending');
});
test('blocks findings even when there are no unresolved findings', () => {
  for (const v of [{ has_any_findings: true }, { has_unresolved_findings: true }]) {
    assert.equal(evaluateReview([code({ ...clear, ...v })], head).state, 'failure');
  }
});
test('fails closed for ambiguous, absent, or malformed Code Review findings', () => {
  assert.equal(evaluateReview([code({ ...clear, has_any_findings: null })], head).state, 'pending');
  assert.equal(evaluateReview([summary({ security_review: clear })], head).state, 'pending');
  assert.equal(evaluateReview([code(clear, { body: '<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 no -->' })], head).state, 'pending');
});

test('rechecks when a PR base branch changes, but not for title or body edits', () => {
  assert.equal(isPullRequestReviewEvent({ action: 'edited', changes: { base: { ref: { from: 'develop' } } } }), true);
  assert.equal(isPullRequestReviewEvent({ action: 'edited', changes: { title: { from: 'old' } } }), false);
  assert.equal(isPullRequestReviewEvent({ action: 'synchronize' }), true);
  assert.equal(isPullRequestReviewEvent({ action: 'closed' }), false);
});

test('requires a complete GitHub timeline before evaluating a review', async () => {
  const path = [];
  const events = await readAllPages(async (page) => {
    path.push(page);
    return page === 1 ? [{ event: 'commented' }, { event: 'reviewed' }] : [{ event: 'base_ref_changed' }];
  }, { pageSize: 2, maxPages: 2 });
  assert.deepEqual(path, [1, 2]);
  assert.equal(baseBranchNeverChanged(events), false);
  await assert.rejects(readAllPages(async () => ({})), /Invalid GitHub page/);
  await assert.rejects(readAllPages(async () => [{ event: 'reviewed' }], { pageSize: 1, maxPages: 1 }),
    /Unable to verify all GitHub pages/);
  await assert.rejects(readAllPages(async () => { throw new Error('GitHub unavailable'); }), /GitHub unavailable/);
});

test('rejects GitHub timeline base changes and cannot accept unrecognized timeline data', () => {
  assert.equal(baseBranchNeverChanged([]), true);
  assert.equal(baseBranchNeverChanged([{ event: 'commented' }, { event: 'reviewed' }]), true);
  assert.equal(baseBranchNeverChanged([{ event: 'automatic_base_change_succeeded' }]), false);
  assert.throws(() => baseBranchNeverChanged([{ body: 'not an event' }]), /Invalid GitHub timeline/);
});

test('requires the current main SHA to be an ancestor of the reviewed head', () => {
  const compare = { base_commit: { sha: old }, merge_base_commit: { sha: old }, behind_by: 0, status: 'ahead' };
  assert.equal(includesCurrentMain(compare, old), true);
  assert.equal(includesCurrentMain(compare, head), false);
  assert.equal(includesCurrentMain({ ...compare, merge_base_commit: { sha: head } }, old), false);
  assert.equal(includesCurrentMain({ ...compare, behind_by: 1, status: 'diverged' }, old), false);
  assert.equal(includesCurrentMain({ ...compare, behind_by: null }, old), false);
  assert.equal(includesCurrentMain(null, old), false);
});
