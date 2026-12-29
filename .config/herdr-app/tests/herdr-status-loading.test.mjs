import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadMods } from "./mod-source.mjs";

function harness() {
  const requests = [];
  const tasks = [];
  const evaluate = loadMods(["status/main.js"], {
    focused: () => null,
    panes: () => [],
    // `gh` waits for the test's reply; the ahead and behind count answers at once.
    exec: (cmd) => cmd === "git" ? Promise.resolve({ code: 0, stdout: "1\t2\n" }) : new Promise((resolve, reject) => requests.push({ resolve, reject })),
  });
  const status = evaluate("Object.create(WorkspaceStatus.prototype)");
  const cx = { notify() {}, spawn: (task) => tasks.push(task(cx)) };
  const load = (branch) => status.load(cx, { id: "sp1", folder: "/repo", machine: null, branch });
  const reply = (index, value) => requests[index].resolve({ code: 0, stdout: JSON.stringify(value) });
  return { status, load, reply, requests, tasks };
}

describe("status: pull request loading", () => {
  it("discards a response for a branch that is no longer shown", async () => {
    const h = harness();
    h.load("first");
    h.load("second");
    h.reply(1, { number: 2, statusCheckRollup: [{ state: "PENDING" }] });
    await h.tasks[1];
    h.reply(0, { number: 1, statusCheckRollup: [{ state: "SUCCESS" }] });
    await h.tasks[0];
    assert.equal(h.status.pr.number, 2);
    assert.equal(h.status.pr.checks, "pending");
    assert.deepEqual({ ...h.status.ahead }, { ahead: 2, behind: 1 });
  });

  it("clears the previous pull request when GitHub is unavailable", async () => {
    const h = harness();
    h.load("first");
    h.reply(0, { number: 1 });
    await h.tasks[0];
    h.load("second");
    h.requests[1].reject(new Error("GitHub is unavailable"));
    await h.tasks[1];
    assert.equal(h.status.pr, null);
  });

  it("discards an outstanding response after the branch disappears", async () => {
    const h = harness();
    h.load("first");
    h.load(null);
    h.reply(0, { number: 1 });
    await h.tasks[0];
    assert.equal(h.status.pr, null);
  });
});
