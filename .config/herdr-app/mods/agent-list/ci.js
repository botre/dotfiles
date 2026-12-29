// Each agent's pull request checks, so a row can show a failed run. One `gh pr list`
// per repository, not per agent: worktrees of one repository share it. Every five
// minutes, or every minute while a run is in progress.

import { agents, panes, shared, setShared, exec } from "herdr";
import { machineOf } from "./model.js";

// { address: { number, url, checks: "pass" | "fail" | "pending" } } for agents whose branch has an open PR.
export const CI = "agents.ci";
const CI_CALM = 5 * 60 * 1000;
const CI_BUSY = 60 * 1000;
const CHECK_FAILED = new Set(["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
const CHECK_PENDING = new Set(["PENDING", "EXPECTED", "QUEUED", "IN_PROGRESS", "WAITING", "REQUESTED"]);

// statusCheckRollup mixes check runs (status, conclusion) and commit statuses
// (state), as the status bar reads it.
export function checks(rollup) {
  if (!rollup?.length) return null;
  const states = rollup.map((c) => c.conclusion || c.state || c.status);
  if (states.some((s) => CHECK_FAILED.has(s))) return "fail";
  if (rollup.some((c) => (c.status && c.status !== "COMPLETED") || CHECK_PENDING.has(c.state))) return "pending";
  return "pass";
}

// The agents on a branch, grouped by machine: [{ machine, cwds: { cwd: [{ address, branch }] } }].
export function byMachine(list, allPanes) {
  const out = new Map();
  for (const a of list) {
    const p = allPanes.find((x) => x.pane === a.pane || x.terminal === a.address);
    if (!p?.cwd || !p.branch) continue;
    const machine = machineOf(a.address) ?? "";
    if (!out.has(machine)) out.set(machine, {});
    (out.get(machine)[p.cwd] ??= []).push({ address: a.address, branch: p.branch });
  }
  return out;
}

// Each folder's repository, as git's common dir, so worktrees of one repository match.
const CI_REPOS = 'for d in "$@"; do r=$(cd "$d" 2>/dev/null && git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) && printf "%s\\t%s\\n" "$d" "$r"; done';

export class CiTracker {
  async sync(now = Date.now()) {
    if (this.busy || now - (this.at ?? 0) < (this.pending ? CI_BUSY : CI_CALM)) return false;
    this.busy = true;
    this.at = now;
    try {
      const result = {};
      for (const [machine, cwds] of byMachine(agents(), panes())) {
        const on = machine || null;
        const r = await exec("sh", ["-c", CI_REPOS, "_", ...Object.keys(cwds)], { on, timeout: 15000 }).catch(() => null);
        const repos = new Map();
        for (const line of (r?.stdout ?? "").split("\n").filter(Boolean)) {
          const [cwd, repo] = line.split("\t");
          if (!repos.has(repo)) repos.set(repo, []);
          repos.get(repo).push(cwd);
        }
        for (const [, folders] of repos) {
          const g = await exec("gh", ["pr", "list", "--state", "open", "--limit", "100", "--json", "number,url,headRefName,statusCheckRollup"], { cwd: folders[0], on, timeout: 30000 }).catch(() => null);
          let prs = [];
          try { prs = g?.code === 0 ? JSON.parse(g.stdout) : []; } catch {}
          const byBranch = new Map(prs.map((pr) => [pr.headRefName, pr]));
          for (const cwd of folders) {
            for (const { address, branch } of cwds[cwd]) {
              const pr = byBranch.get(branch);
              if (pr) result[address] = { number: pr.number, url: pr.url, checks: checks(pr.statusCheckRollup) };
            }
          }
        }
      }
      this.pending = Object.values(result).some((c) => c.checks === "pending");
      setShared(CI, result);
      return true;
    } finally { this.busy = false; }
  }
}
