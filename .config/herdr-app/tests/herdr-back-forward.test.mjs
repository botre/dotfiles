import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadMods, memoryStorage, plain } from "./mod-source.mjs";

const H = await import("../mods/back-forward/history.js");

const at = (space, tab, pane = `${tab}-p`) => ({ space, tab, pane });
const ALL = new Set(["a1", "a2", "b1", "box/c1"]);

// Visits each place in turn, far enough apart that no arrival window is open.
function visit(h, places) {
  let now = 0;
  for (const p of places) H.follow(h, p, (now += 5000));
  return now;
}

// A step as Herdr would land it: a render on the right tab with another pane, then the pane.
function walk(h, direction, now, reachable = ALL) {
  const target = H.start(h, direction, reachable, now);
  if (!target) return null;
  H.follow(h, { space: target.space, tab: target.tab, pane: "elsewhere" }, now + 10);
  H.follow(h, target, now + 20);
  return target;
}

describe("back and forward history", () => {
  it("adds a step for a new tab or space, and only updates it for another pane", () => {
    const h = H.create();
    visit(h, [at("a", "a1", "left"), at("a", "a1", "right")]);
    assert.deepEqual(plain(h.steps), [{ space: "a", tab: "a1", pane: "right" }]);
    H.follow(h, at("b", "b1"), 30000);
    assert.equal(h.steps.length, 2);
    assert.deepEqual(plain(h.recent), [{ space: "b", tab: "b1" }, { space: "a", tab: "a1" }]);
    // A missing pane keeps the last one.
    H.follow(h, { space: "b", tab: "b1", pane: null }, 40000);
    assert.equal(h.steps[1].pane, "b1-p");
  });

  it("steps back and forward to the pane each tab was left with", () => {
    const h = H.create();
    visit(h, [at("a", "a1", "left"), at("b", "b1"), at("box/c", "box/c1")]);
    assert.deepEqual(plain(walk(h, -1, 20000)), { space: "b", tab: "b1", pane: "b1-p" });
    assert.deepEqual(plain(walk(h, -1, 30000)), { space: "a", tab: "a1", pane: "left" });
    assert.equal(H.nextIndex(h, -1, ALL), null);
    assert.equal(walk(h, 1, 40000).tab, "b1");
    assert.equal(walk(h, 1, 50000).tab, "box/c1");
    assert.equal(H.nextIndex(h, 1, ALL), null);
  });

  it("doesn't add a step for a render that lands between the selection commands", () => {
    const h = H.create();
    visit(h, [at("a", "a1", "split-2"), at("b", "b1")]);
    const target = H.start(h, -1, ALL, 100000);
    H.follow(h, at("b", "b1"), 100001);
    H.follow(h, { space: "a", tab: "a1", pane: "split-1" }, 100002);
    assert.equal(target.pane, "split-2");
    assert.equal(h.steps.length, 2);
    assert.equal(h.index, 0);
  });

  it("drops the forward steps when you go somewhere new after Back", () => {
    const h = H.create();
    visit(h, [at("a", "a1"), at("b", "b1"), at("box/c", "box/c1")]);
    walk(h, -1, 100000);
    walk(h, -1, 110000);
    H.follow(h, at("a", "a2"), 120000);
    assert.deepEqual(h.steps.map((s) => s.tab), ["a1", "a2"]);
    assert.equal(H.nextIndex(h, 1, ALL), null);
  });

  it("skips closed, parked and snoozed tabs, and a repeat of the tab shown", () => {
    const h = H.create();
    visit(h, [at("a", "a1"), at("b", "b1"), at("a", "a1"), at("a", "a2")]);
    // b1 is closed or parked: it isn't reachable.
    const reachable = new Set(["a1", "a2"]);
    assert.equal(walk(h, -1, 100000, reachable).tab, "a1");
    assert.equal(H.nextIndex(h, -1, reachable), null);
    assert.deepEqual(plain(H.recentTabs(h, reachable)).map((r) => r.tab), ["a1", "a2"]);
  });

  it("stops at its limits", () => {
    const h = H.create();
    visit(h, Array.from({ length: H.MAX_STEPS + 20 }, (_, i) => at(`s${i}`, `t${i}`)));
    assert.equal(h.steps.length, H.MAX_STEPS);
    assert.equal(h.steps[0].tab, "t20");
    assert.equal(h.recent.length, H.MAX_RECENT);
  });

  it("comes back from a save where it was, without the step in progress, and starts empty from a bad one", () => {
    const h = H.create();
    visit(h, [at("a", "a1"), at("b", "b1"), at("box/c", "box/c1")]);
    walk(h, -1, 100000);
    H.start(h, -1, ALL, 200000);
    const back = H.load(H.save(h));
    assert.deepEqual(plain(back), plain({ ...h, goingTo: null }));
    assert.equal(H.nextIndex(back, 1, ALL), 2);
    for (const text of [null, "", "{", "[]", JSON.stringify({ version: 1, steps: [at("a", "a1")] })]) assert.deepEqual(plain(H.load(text)), plain(H.create()));
    const odd = H.load(JSON.stringify({ version: 2, index: 2, steps: [{ space: "a" }, at("a", "a1"), { space: "b", tab: "b1", pane: 7 }, at("a", "a2")], recent: [{ space: "a", tab: "a1" }, { space: "a", tab: "a1" }, 4] }));
    assert.deepEqual(plain(odd.steps), [at("a", "a1"), { space: "b", tab: "b1", pane: null }, at("a", "a2")]);
    assert.equal(odd.index, 1);
    assert.deepEqual(plain(odd.recent), [{ space: "a", tab: "a1" }]);
  });
});

// main.js with a recorded Herdr.
function mod({ focus, store = {}, labels = {} }) {
  const commands = [];
  const spaces = () => [{ id: "a", active: true, tabs: [{ id: "a1", named: true, name: "Fix login" }, { id: "a2", named: false, name: "2" }] }, { id: "b", tabs: [{ id: "b1", named: true, name: "Parked work" }] }];
  const panes = () => [
    { tab: "a1", pane: "left", terminal: "t1", program: { name: "Claude Code", agent: true }, status: "idle" },
    { tab: "a1", pane: "right", terminal: "t2", program: { name: "zsh" } },
    { tab: "a2", pane: "a2-p", terminal: "t3", program: { name: "zsh" } },
    { tab: "b1", pane: "b1-p", terminal: "t4", program: { name: "Codex", agent: true }, status: "idle" },
  ];
  const terminals = () => ["t1", "t2", "t3", "t4"].map((address) => ({ address, labels: labels[address] ?? {}, turn: 1 }));
  const evaluate = loadMods(["back-forward/projects.js", "back-forward/main.js"], {
    H, checking: () => false, focused: () => focus(), spaces, panes, terminals, props: () => null, nextCommand: () => new Promise(() => {}),
    shared: (k) => (k === "projects.list" ? [{ id: "github.com/o/x", name: "X" }] : null),
    run: (command, args) => commands.push([command, JSON.parse(JSON.stringify(args))]), localStorage: memoryStorage(store),
  });
  const m = evaluate("new BackForward()");
  m.init(null, { spawn() {}, focus_handle: () => ({ focus() {} }) });
  return { m, commands, evaluate };
}

describe("back and forward mod", () => {
  it("selects the space, the tab and the saved pane", () => {
    let where = at("a", "a1", "right");
    const t = mod({ focus: () => where });
    H.follow(t.m.history, where, 0);
    H.follow(t.m.history, at("a", "a2"), 5000);
    where = at("a", "a2");
    t.m.go(-1);
    assert.deepEqual(t.commands, [["tab.select", { id: "a1" }], ["pane.focus", { pane: "right" }]]);
  });

  it("skips a tab whose agent was parked since", () => {
    let where = at("b", "b1");
    // b1's agent is parked: settled at its current turn.
    const t = mod({ focus: () => where, labels: { t4: { "inbox.settled": "0:1" } } });
    H.follow(t.m.history, where, 0);
    H.follow(t.m.history, at("a", "a1", "left"), 5000);
    where = at("a", "a1", "left");
    t.m.go(-1);
    assert.deepEqual(t.commands, []);
  });

  it("names recent tabs, and their projects", () => {
    const t = mod({ focus: () => at("a", "a1"), labels: { t1: { project: "github.com/o/x" } } });
    const rows = plain(t.evaluate("recentRows(recent, spaces(), panes(), new Map(terminals().map((k) => [k.address, k])), shared('projects.list'), null)", { recent: [{ space: "a", tab: "a1" }, { space: "a", tab: "a2" }, { space: "gone", tab: "x" }] }));
    assert.deepEqual(rows.map((r) => [r.name, r.project]), [["Fix login", "X"], ["zsh", "Scratch"]]);
  });

  it("keeps the history and a new copy reads it back", () => {
    const store = {};
    const where = at("a", "a1", "left");
    const t = mod({ focus: () => where, store });
    H.follow(t.m.history, where, 0);
    t.m.keep();
    assert.deepEqual(plain(mod({ focus: () => where, store }).m.history.steps), [where]);
  });
});
