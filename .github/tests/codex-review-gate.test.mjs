import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateReview, isPullRequestReviewEvent } from '../scripts/codex-review-result.mjs';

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
