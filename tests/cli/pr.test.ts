import { describe, expect, it } from "vitest";
import { createJevPullRequest } from "../../src/cli/pr.js";

const repo = "jev-merge-queue-lab/jev-dev-harness";
const root = "repos/" + repo;
const id = 1379653251;
const author = 67067508;
const head = "feat/topic";
const oid = "a".repeat(40);
const url = "https://github.com/" + repo + "/pull/22";
const rules = [
  { type: "pull_request" },
  { type: "merge_queue", parameters: {
    grouping_strategy: "ALLGREEN", merge_method: "SQUASH", max_entries_to_build: 1, max_entries_to_merge: 1,
  } },
  { type: "required_status_checks", parameters: {
    strict_required_status_checks_policy: true, required_status_checks: [
      { context: "Build, typecheck, tests & offline lint", integration_id: 15368 },
      { context: "JEV Queue / Independent Codex Review", integration_id: 6063803 },
    ],
  } },
];

function fixture({
  viewer = author, repositoryId = id, pr = {}, firstRules = rules,
  nextRules = rules, alreadyExists = false, queueError = false, reread = {},
}: {
  viewer?: number; repositoryId?: number; pr?: Record<string, unknown>;
  firstRules?: typeof rules; nextRules?: typeof rules; alreadyExists?: boolean; queueError?: boolean; reread?: Record<string, unknown>;
} = {}) {
  const calls: string[][] = [];
  let seenRules = 0;
  const run = (input: readonly string[]) => {
    calls.push([...input]);
    if (input[0] === "pr") {
      if (queueError) throw new Error("Temporary provider failure");
      return "";
    }
    const route = input[3];
    if (route === "user") return JSON.stringify({ id: viewer });
    if (route === root) return JSON.stringify({ id: repositoryId, full_name: repo });
    if (route === root + "/rules/branches/main") return JSON.stringify(seenRules++ ? nextRules : firstRules);
    if (route === root + "/branches/feat%2Ftopic") return JSON.stringify({ name: head, commit: { sha: oid } });
    if (route === root + "/pulls" || route === root + "/pulls/22") {
      if (alreadyExists) throw new Error("A pull request already exists");
      return JSON.stringify({
        number: 22, html_url: url, state: "open", draft: false, user: { id: author },
        base: { ref: "main", repo: { id } }, head: { ref: head, sha: oid, repo: { id } }, ...pr, ...(route.endsWith("/22") ? reread : {}),
      });
    }
    throw new Error("Unexpected endpoint");
  };
  return {
    run, calls, queueCalls: () => calls.filter(a => a[0] === "pr"),
    createCalls: () => calls.filter(a => a[3] === root + "/pulls"),
  };
}

describe("JEV maintainer PR queue", () => {
  it("creates exactly one PR and requests the queue with only the confirmed head", () => {
    const f = fixture();
    expect(createJevPullRequest({ head, title: "Title", body: "@literal text" }, f.run)).toEqual({ url, queue: "requested" });
    expect(f.createCalls()).toHaveLength(1);
    expect(f.createCalls()[0]).toContain("body=@literal text");
    expect(f.queueCalls()).toEqual([[
      "pr", "merge", "22", "--repo", "github.com/" + repo, "--auto", "--match-head-commit", oid,
    ]]);
  });
  it("does not queue a new draft", () => {
    const f = fixture({ pr: { draft: true } });
    expect(createJevPullRequest({ head, title: "Title", draft: true }, f.run)).toEqual({ url, queue: "draft" });
    expect(f.queueCalls()).toHaveLength(0);
  });
  it("does not create a PR under a different GitHub identity", () => {
    const f = fixture({ viewer: 1 });
    expect(() => createJevPullRequest({ head, title: "Title" }, f.run)).toThrow("restricted");
    expect(f.createCalls()).toHaveLength(0);
  });
  it("does not use an unexpected repository", () => {
    const f = fixture({ repositoryId: 1 });
    expect(() => createJevPullRequest({ head, title: "Title" }, f.run)).toThrow("repository identity");
    expect(f.createCalls()).toHaveLength(0);
  });
  it("does not create a ready PR without the protected queue", () => {
    const f = fixture({ firstRules: rules.filter(r => r.type !== "merge_queue") });
    expect(() => createJevPullRequest({ head, title: "Title" }, f.run)).toThrow("pinned checks");
    expect(f.createCalls()).toHaveLength(0);
  });
  it("does not request the queue if either pinned protection disappears", () => {
    const f = fixture({ nextRules: rules.filter(r => r.type !== "required_status_checks") });
    expect(createJevPullRequest({ head, title: "Title" }, f.run).queue).toBe("not-requested");
    expect(f.queueCalls()).toHaveLength(0);
  });
  it.each([
    { draft: true }, { user: { id: 1 } }, { base: { ref: "develop", repo: { id } } },
    { head: { ref: head, repo: { id }, sha: "b".repeat(40) } },
  ])("does not queue a PR outside scope", pr => {
    const f = fixture({ pr });
    expect(createJevPullRequest({ head, title: "Title" }, f.run).queue).toBe("not-requested");
    expect(f.queueCalls()).toHaveLength(0);
  });
  it("does not queue when the freshly created PR is retargeted before enqueue", () => {
    const f = fixture({ reread: { base: { ref: "develop", repo: { id } } } });
    expect(createJevPullRequest({ head, title: "Title" }, f.run).queue).toBe("not-requested");
    expect(f.queueCalls()).toHaveLength(0);
  });
  it("does not adopt an existing PR after a duplicate creation response", () => {
    const f = fixture({ alreadyExists: true });
    expect(() => createJevPullRequest({ head, title: "Title" }, f.run)).toThrow("already exists");
    expect(f.createCalls()).toHaveLength(1);
    expect(f.queueCalls()).toHaveLength(0);
  });
  it("keeps the URL when an accepted enqueue cannot be confirmed", () => {
    const f = fixture({ queueError: true });
    expect(createJevPullRequest({ head, title: "Title" }, f.run)).toMatchObject({ url, queue: "unconfirmed" });
    expect(f.queueCalls()).toHaveLength(1);
  });
});
