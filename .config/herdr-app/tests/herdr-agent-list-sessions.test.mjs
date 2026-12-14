import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadMods, plain } from "./mod-source.mjs";

const evaluate = loadMods(["agent-list/model.js"]);
const terminal = {
  address: "vps/t7", state: "live", created_ms: 1000,
  foreground: { pid: 42, argv: ["codex"] },
  program: { agent: true }, title: "✦ Fix login | api", status: "working",
  labels: { "summary.goal": "Fix login", "summary.activity": "Trace cookies", "summary.updated": "100" },
};
const observe = (t, previous, now = 200000, start = 10000) => evaluate(`observe(${JSON.stringify(t)}, ${JSON.stringify(previous) ?? "undefined"}, ${now}, ${start})`);

describe("agent-list: session timing", () => {
  it("keeps activity age on refresh and resets it only for a different activity", () => {
    const first = observe(terminal);
    const refresh = observe({ ...terminal, labels: { ...terminal.labels, "summary.updated": "110" } }, first);
    assert.equal(refresh.activityAt, 100000);
    assert.equal(refresh.updatedAt, 110000);
    const next = observe({ ...terminal, labels: { ...terminal.labels, "summary.activity": "Test fix", "summary.updated": "120" } }, refresh);
    assert.equal(next.activityAt, 120000);
  });

  it("discards old summaries after resume and accepts the new process's update", () => {
    const previous = observe(terminal);
    const resumed = { ...terminal, foreground: { pid: 43, argv: ["codex"] } };
    const stale = observe(resumed, previous, 200000, 150000);
    assert.equal(stale.activityAt, null);
    assert.equal(stale.goal, "");
    const fresh = observe({ ...resumed, labels: { ...resumed.labels, "summary.updated": "160" } }, stale, 200000, 150000);
    assert.equal(fresh.activityAt, 160000);
    assert.equal(fresh.startedAt, 150000);
  });

  it("keeps a resumed conversation's goal, but not the earlier run's activity", () => {
    const labels = { ...terminal.labels, "summary.pid": "42", "summary.session": "s1", "herdr.session": "s1", "herdr.session.pid": "43" };
    const resumed = observe({ ...terminal, foreground: { pid: 43, argv: ["codex"] }, labels }, undefined, 200000, 150000);
    assert.equal(resumed.goal, "Fix login");
    assert.equal(resumed.activity, "");
    assert.equal(resumed.updatedAt, null);
    const other = observe({ ...terminal, foreground: { pid: 43, argv: ["codex"] }, labels: { ...labels, "herdr.session": "s2" } }, undefined, 200000, 150000);
    assert.equal(other.goal, "");
  });

  it("does not infer activity duration from a status change or malformed update", () => {
    for (const timestamp of ["", "oops", "999999999999"]) {
      const record = observe({ ...terminal, status_ms: 10000, labels: { ...terminal.labels, "summary.updated": timestamp } });
      assert.equal(record.activityAt, null);
      assert.equal(record.updatedAt, null);
    }
  });

  it("rejects old summary labels after resume even when process age is unavailable", () => {
    const previous = observe(terminal);
    const resumed = { ...terminal, foreground: { pid: 43, argv: ["codex"] } };
    const first = observe(resumed, previous, 200000, null);
    assert.equal(first.activityAt, null);
    const next = observe(resumed, first, 210000, null);
    assert.equal(next.activityAt, null);
    const fresh = observe({ ...resumed, labels: { ...resumed.labels, "summary.updated": "220" } }, next, 220000, null);
    assert.equal(fresh.activityAt, 220000);
  });

  it("parses Linux and macOS process age, including overnight sessions", () => {
    for (const [value, milliseconds] of [["00:45", 45000], ["01:02:03", 3723000], ["1-02:03:04", 93784000]]) {
      assert.equal(evaluate(`parseElapsed(${JSON.stringify(value)})`), milliseconds);
    }
    assert.equal(evaluate('parseElapsed("unknown")'), null);
  });

  it("times every agent, remote ones included, but no plain shell or replaced process", () => {
    const agent = { ...terminal, turn: 3 };
    const shell = { ...terminal, address: "t1", program: { agent: false }, foreground: { pid: 1, argv: ["zsh"] } };
    const times = (record) => plain(evaluate(`sessionTimes(${JSON.stringify([agent, shell])}, ${JSON.stringify({ "vps/t7": record })}, {}, 200000)`));
    const record = observe(agent);
    assert.deepEqual(times(record), { "vps/t7": { activityAt: 100000, startedAt: 10000, updatedAt: 100000 } });
    assert.equal(times({ ...record, pid: 7 })["vps/t7"].startedAt, null);
  });
});
