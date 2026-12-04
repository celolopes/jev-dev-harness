const shaPattern = /^[a-f0-9]{40}$/;
const baseChanges = new Set(['base_ref_changed', 'automatic_base_change_succeeded']);

export async function readAllPages(readPage, { pageSize = 100, maxPages = 10 } = {}) {
  const items = [];
  for (let page = 1; page <= maxPages; page++) {
    const batch = await readPage(page, pageSize);
    if (!Array.isArray(batch) || batch.length > pageSize) {
      throw new Error('Invalid GitHub page; leaving the status pending');
    }
    items.push(...batch);
    if (batch.length < pageSize) return items;
  }
  throw new Error('Unable to verify all GitHub pages; leaving the status pending');
}

export function baseBranchNeverChanged(events) {
  if (!Array.isArray(events) || !events.every((item) => typeof item?.event === 'string' && item.event.length > 0)) {
    throw new Error('Invalid GitHub timeline; leaving the status pending');
  }
  return !events.some(({ event }) => baseChanges.has(event));
}

export function includesCurrentMain(comparison, main) {
  return typeof main === 'string' && shaPattern.test(main) &&
    comparison?.base_commit?.sha === main &&
    comparison?.merge_base_commit?.sha === main &&
    comparison.behind_by === 0 &&
    ['ahead', 'identical'].includes(comparison.status);
}
