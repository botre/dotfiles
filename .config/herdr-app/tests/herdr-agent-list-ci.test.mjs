import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadMods, plain } from "./mod-source.mjs";

describe("agent-list: pull request checks", () => {
  const setup = ({ agents = [], panes = [], repos = {}, prs = {} } = {}) => {
    const calls = [];
    const store = {};
    const evaluate = loadMods(["agent-list/model.js", "agent-list/ci.js"], {
      agents: () => agents,
      panes: () => panes,
      shared: (k) => store[k], setShared: (k, v) => { store[k] = v; },
      exec: async (cmd, args, opts) => {
        calls.push({ cmd, args, opts });
        if (cmd === "sh") return { code: 0, stdout: args.slice(3).map((d) => `${d}\t${repos[d]}\n`).join("") };
        return { code: 0, stdout: JSON.stringify(prs[repos[opts.cwd]] ?? []) };
      },
    });
    return { evaluate, calls, store };
  };

  it("reads a rollup as fail, pending or pass", () => {
    const { evaluate } = setup();
    assert.equal(evaluate('checks([{ conclusion: "SUCCESS" }, { conclusion: "FAILURE" }])'), "fail");
    assert.equal(evaluate('checks([{ status: "IN_PROGRESS" }])'), "pending");
    assert.equal(evaluate('checks([{ state: "PENDING" }])'), "pending");
    assert.equal(evaluate('checks([{ conclusion: "SUCCESS" }, { state: "SUCCESS" }])'), "pass");
    assert.equal(evaluate("checks([])"), null);
  });

  it("asks GitHub once per repository, worktrees included, and maps each agent's branch", async () => {
    const s = setup({
      agents: [{ address: "t1", pane: "p1" }, { address: "t2", pane: "p2" }, { address: "t3", pane: "p3" }],
      panes: [
        { pane: "p1", cwd: "/repo", branch: "main" },
        { pane: "p2", cwd: "/wt/fix", branch: "fix" },
        { pane: "p3", cwd: "/tmp", branch: null },
      ],
      repos: { "/repo": "/repo/.git", "/wt/fix": "/repo/.git" },
      prs: { "/repo/.git": [{ number: 9, url: "https://github.com/o/r/pull/9", headRefName: "fix", statusCheckRollup: [{ conclusion: "FAILURE" }] }] },
    });
    assert.equal(await s.evaluate("tracker = new CiTracker()").sync(1e9), true);
    assert.equal(s.calls.filter((c) => c.cmd === "gh").length, 1);
    assert.deepEqual(plain(s.store["agents.ci"]), { t2: { number: 9, url: "https://github.com/o/r/pull/9", checks: "fail" } });
  });

  it("waits five minutes between checks, or one while a run is in progress", async () => {
    const pending = [{ number: 1, url: "u", headRefName: "b", statusCheckRollup: [{ status: "IN_PROGRESS" }] }];
    const s = setup({ agents: [{ address: "t1", pane: "p1" }], panes: [{ pane: "p1", cwd: "/r", branch: "b" }], repos: { "/r": "/r/.git" }, prs: { "/r/.git": pending } });
    const tracker = s.evaluate("new CiTracker()");
    assert.equal(await tracker.sync(1e9), true);
    assert.equal(await tracker.sync(1e9 + 30e3), false);
    assert.equal(await tracker.sync(1e9 + 61e3), true);
    pending[0].statusCheckRollup = [{ conclusion: "SUCCESS" }];
    await tracker.sync(1e9 + 122e3);
    assert.equal(await tracker.sync(1e9 + 200e3), false);
    assert.equal(await tracker.sync(1e9 + 423e3), true);
  });

  it("runs on the agent's own machine", async () => {
    const s = setup({ agents: [{ address: "mac/t1", pane: "p1" }], panes: [{ pane: "p1", cwd: "/r", branch: "b" }], repos: { "/r": "/r/.git" } });
    await s.evaluate("new CiTracker()").sync(1e9);
    assert.ok(s.calls.every((c) => c.opts.on === "mac"));
  });
});
