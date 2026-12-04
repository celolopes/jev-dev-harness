const authorId = 199175422;
const authorLogin = 'chatgpt-codex-connector[bot]';
const stamp = '<!-- codex-pull-request-review-summary -->';
const statePattern = /^<!-- codex-review-state:v1 (.+) -->$/gm;
const shaPattern = /^[a-f0-9]{40}$/;
const pending = (description) => ({ state: 'pending', description });

export function evaluateReview(comments, head) {
  if (!shaPattern.test(head)) throw new Error('Invalid head SHA');
  const summaries = comments.filter((comment) =>
    comment?.user?.id === authorId && comment.user.login === authorLogin &&
    comment.user.type === 'Bot' && typeof comment.body === 'string' &&
    comment.body.startsWith(stamp)
  ).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)) || b.id - a.id);
  if (summaries.length === 0) return pending('Waiting for the official Codex Code Review summary');
  const records = [...summaries[0].body.matchAll(statePattern)];
  if (records.length !== 1) return pending('Codex review result format could not be verified');
  let record;
  try { record = JSON.parse(records[0][1]); } catch { return pending('Unrecognized Codex review result'); }
  const code = record?.code_review;
  if (code?.commit_sha !== head) return pending('Waiting for Codex review of the current commit');
  if (code.status !== 'completed') return pending('Codex Code Review has not completed for this commit');
  if (code.has_any_findings === true || code.has_unresolved_findings === true) {
    return { state: 'failure', description: 'Codex Code Review reported findings for this commit' };
  }
  if (code.has_any_findings !== false || code.has_unresolved_findings !== false) {
    return pending('Codex Code Review did not provide a clear clean verdict');
  }
  return { state: 'success', description: 'Codex Code Review completed with no findings on this commit' };
}

export function isPullRequestReviewEvent(event) {
  if (event?.action === 'edited') return event.changes?.base?.ref != null;
  return ['opened', 'reopened', 'synchronize', 'ready_for_review', 'converted_to_draft']
    .includes(event?.action);
}
