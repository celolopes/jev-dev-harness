import { execFileSync } from "node:child_process";

const repository = "jev-merge-queue-lab/jev-dev-harness";
const repoPath = "repos/" + repository;
const repoId = 1379653251;
const ownerId = 67067508;
const base = "main";
const sha = /^[0-9a-f]{40}$/;

type RunGh = (args: readonly string[]) => string;

interface Options {
  head: string;
  title: string;
  body?: string;
  draft?: boolean;
}

interface PullRequest {
  number: number;
  html_url: string;
  state: string;
  draft: boolean;
  user: { id: number };
  base: { ref: string; repo: { id: number } };
  head: { ref: string; sha: string; repo: { id: number } };
}

interface RulesetRule {
  type: string;
  parameters?: {
    grouping_strategy?: string;
    merge_method?: string;
    max_entries_to_build?: number;
    max_entries_to_merge?: number;
    strict_required_status_checks_policy?: boolean;
    required_status_checks?: { context: string; integration_id: number }[];
  };
}

const runGh: RunGh = args => execFileSync("gh", [...args], {
  encoding: "utf8",
  timeout: 30_000,
  maxBuffer: 1024 * 1024,
  windowsHide: true,
  stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, GH_HOST: "github.com", GH_PROMPT_DISABLED: "1", GH_DEBUG: "" },
});

export function createJevPullRequest(options: Options, run: RunGh = runGh) {
  const { head, title, body = "", draft = false } = options;
  if (head === base || /^gh-readonly-queue(?:\/|$)/i.test(head) ||
      !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,239}$/.test(head) ||
      head.includes("..") || head.split("/").some(x => !x || x.startsWith(".") || x.endsWith(".lock")) ||
      !title.trim()) throw new Error("Supply a published topic branch and a non-empty title.");

  const request = <T>(endpoint: string, flags: string[] = []): T =>
    JSON.parse(run(["api", "--hostname", "github.com", endpoint, ...flags])) as T;

  const viewer = request<{ id: number }>("user");
  if (viewer?.id !== ownerId) throw new Error("This command is restricted to the JEV maintainer's GitHub account.");
  const repo = request<{ id: number; full_name: string }>(repoPath);
  if (repo?.id !== repoId || repo.full_name !== repository) throw new Error("Cannot verify the JEV repository identity.");

  const pinned = () => {
    const rules = request<RulesetRule[]>(repoPath + "/rules/branches/" + base);
    if (!Array.isArray(rules) || !rules.some(r => r.type === "pull_request") ||
        !rules.some(r => r.type === "merge_queue" && r.parameters?.grouping_strategy === "ALLGREEN" &&
          r.parameters.merge_method === "SQUASH" && r.parameters.max_entries_to_build === 1 &&
          r.parameters.max_entries_to_merge === 1)) return false;
    return rules.some(r => {
      const p = r.parameters;
      if (r.type !== "required_status_checks" || p?.strict_required_status_checks_policy !== true) return false;
      return [
        ["Build, typecheck, tests & offline lint", 15368],
        ["JEV Queue / Independent Codex Review", 6063803],
      ].every(([name, app]) => p.required_status_checks?.some(c => c.context === name && c.integration_id === app));
    });
  };
  if (!draft && !pinned()) throw new Error("The main merge queue and both pinned checks must be active.");

  const branch = request<{ name: string; commit: { sha: string } }>(
    repoPath + "/branches/" + encodeURIComponent(head),
  );
  if (branch?.name !== head || !sha.test(branch.commit?.sha ?? "")) {
    throw new Error("Cannot verify the head branch in the JEV repository.");
  }

  // A single POST creates the PR. Never search for or reuse an existing PR.
  const pr = request<PullRequest>(repoPath + "/pulls", [
    "--method", "POST", "-f", "title=" + title, "-f", "body=" + body,
    "-f", "base=" + base, "-f", "head=" + head, "-F", "draft=" + String(draft),
  ]);
  if (!Number.isSafeInteger(pr?.number) || pr.number < 1 ||
      pr.html_url !== "https://github.com/" + repository + "/pull/" + pr.number) {
    throw new Error("GitHub did not identify the new PR; check the pull request list before retrying.");
  }

  const matchingPr = (candidate: PullRequest) =>
    candidate?.number === pr.number && candidate.html_url === pr.html_url &&
    candidate.state === "open" && candidate.draft === draft && candidate.user?.id === ownerId &&
    candidate.base?.ref === base && candidate.base.repo?.id === repoId &&
    candidate.head?.repo?.id === repoId && candidate.head.ref === head && candidate.head.sha === branch.commit.sha;
  const outOfScope = { url: pr.html_url, queue: "not-requested", reason: "The new PR did not match all scope and head checks." } as const;
  if (!matchingPr(pr)) return outOfScope;
  if (draft) return { url: pr.html_url, queue: "draft" } as const;

  try {
    if (!pinned()) return { url: pr.html_url, queue: "not-requested", reason: "Required queue protections changed." } as const;
    if (!matchingPr(request<PullRequest>(repoPath + "/pulls/" + pr.number))) return outOfScope;
    // Without a merge strategy and with prompting disabled, gh refuses a direct
    // merge if the base stops requiring a queue. Never pass --admin.
    run(["pr", "merge", String(pr.number), "--repo", "github.com/" + repository, "--auto",
      "--match-head-commit", branch.commit.sha]);
    return { url: pr.html_url, queue: "requested" } as const;
  } catch {
    return { url: pr.html_url, queue: "unconfirmed", reason: "Check the PR before retrying the queue request." } as const;
  }
}

export function runCreateJevPullRequest(options: Options) {
  try {
    const result = createJevPullRequest(options);
    console.log(result.url);
    if (result.queue === "requested") console.log("Merge queue requested. This does not mean the PR has merged.");
    else if (result.queue === "draft") console.log("Draft created without a queue request.");
    else {
      console.error(result.reason);
      process.exitCode = 1;
    }
  } catch (err) {
    // Child process errors can contain arguments or provider output. Never print them.
    console.error(err instanceof Error && !("status" in err) && !("code" in err) && !(err instanceof SyntaxError)
      ? err.message
      : "GitHub CLI did not confirm PR creation. Check your GitHub login and PR list before retrying.");
    process.exitCode = 1;
  }
}
