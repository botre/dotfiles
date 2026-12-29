// Each agent's pull request checks, so a row can show a failed run. An agent counts
// when it has a checkout to itself, as a worktree per task gives it. One `gh pr list`
// per repository, not per agent: worktrees of one repository share it. Every five
// minutes, or every minute while a run is in progress.

import { agents, terminals, shared, setShared, exec } from "herdr";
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

// The agents' folders, grouped by machine: Map(machine => { cwd: [address] }). An agent's
// pane has no folder (only a shell reports one), so it comes from its terminal.
export function byMachine(list, allTerminals) {
  const out = new Map();
  for (const a of list) {
    const cwd = allTerminals.find((t) => t.address === a.address)?.cwd;
    if (!cwd) continue;
    const machine = machineOf(a.address) ?? "";
    if (!out.has(machine)) out.set(machine, {});
    (out.get(machine)[cwd] ??= []).push(a.address);
  }
  return out;
}

// Each folder's repository (git's common dir, so worktrees of one repository match)
// and checked-out branch, one line per folder in a repository.
const CI_REPOS = 'for d in "$@"; do cd "$d" 2>/dev/null || continue; r=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || continue; printf "%s\\t%s\\t%s\\n" "$d" "$r" "$(git branch --show-current)"; done';

export class CiTracker {
  async sync(now = Date.now()) {
    if (this.busy || now - (this.at ?? 0) < (this.pending ? CI_BUSY : CI_CALM)) return false;
    const groups = byMachine(agents(), terminals());
    // Right after a start Herdr hasn't listed the agents yet: try again on the next tick.
    if (!groups.size) return false;
    this.busy = true;
    this.at = now;
    try {
      const result = {};
      for (const [machine, cwds] of groups) {
        const on = machine || null;
        const r = await exec("sh", ["-c", CI_REPOS, "_", ...Object.keys(cwds)], { on, timeout: 15000 }).catch(() => null);
        const repos = new Map();
        const branchOf = {};
        for (const line of (r?.stdout ?? "").split("\n").filter(Boolean)) {
          const [cwd, repo, branch] = line.split("\t");
          if (!branch) continue;
          branchOf[cwd] = branch;
          if (!repos.has(repo)) repos.set(repo, []);
          repos.get(repo).push(cwd);
        }
        for (const [, folders] of repos) {
          const g = await exec("gh", ["pr", "list", "--state", "open", "--limit", "100", "--json", "number,url,headRefName,statusCheckRollup"], { cwd: folders[0], on, timeout: 30000 }).catch(() => null);
          let prs = [];
          try { prs = g?.code === 0 ? JSON.parse(g.stdout) : []; } catch {}
          const byBranch = new Map(prs.map((pr) => [pr.headRefName, pr]));
          for (const cwd of folders) {
            const pr = byBranch.get(branchOf[cwd]);
            // Agents sharing a checkout can't be told apart (one may work in a worktree
            // while its process stays here), so only an agent with its own checkout counts.
            if (!pr || cwds[cwd].length > 1) continue;
            result[cwds[cwd][0]] = { number: pr.number, url: pr.url, checks: checks(pr.statusCheckRollup) };
          }
        }
      }
      this.pending = Object.values(result).some((c) => c.checks === "pending");
      setShared(CI, result);
      return true;
    } finally { this.busy = false; }
  }
}
