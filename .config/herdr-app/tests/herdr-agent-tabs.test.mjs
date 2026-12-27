import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadMods } from "./mod-source.mjs";

describe("agent-tabs", () => {
  const evaluate = loadMods(["agent-tabs/projects.js", "agent-tabs/main.js"]);
  const ids = (expression, values) => JSON.parse(evaluate(`JSON.stringify(${expression}.map((t) => t.id))`, values));
  const tab = (id, active = false) => ({ id, active });
  const agentPane = (tabId, terminal) => ({ tab: tabId, terminal, program: { agent: true } });

  it("keeps one of each mod tab, the one in view first, and every other tab", () => {
    const tabs = [tab("o1"), tab("a"), tab("o2", true), tab("mix"), tab("f1")];
    const all = [
      { tab: "o1", terminal: null, mod: "agent-list" },
      agentPane("a", "t1"),
      { tab: "o2", terminal: null, mod: "agent-list" },
      { tab: "mix", terminal: null, mod: "agent-list" }, agentPane("mix", "t2"),
      { tab: "f1", terminal: null, mod: "files" },
    ];
    assert.deepEqual(ids("oneModTab(tabs, all)", { tabs, all }), ["a", "o2", "mix", "f1"]);
  });

  it("hides a tab only when every agent in it is snoozed, unless it was opened on purpose", () => {
    const space = { tabs: [tab("a"), tab("b"), tab("c"), tab("d", true), tab("e"), tab("f"), tab("g")] };
    const all = [
      agentPane("a", "t1"),
      agentPane("b", "t2"), agentPane("b", "t3"),
      { tab: "c", terminal: "t4", program: { shell: true } },
      agentPane("d", "t5"),
      agentPane("e", "t6"),
      agentPane("f", "t7"),
      { tab: "g", terminal: "t8", program: { agent: false }, status: null },
      { tab: "g", terminal: "t9", program: { shell: true }, status: null },
    ];
    const terms = new Map([
      ["t1", { labels: { "inbox.snoozed": "5000" } }],
      ["t2", { labels: { "inbox.snoozed": "5000" } }],
      ["t4", { labels: { "inbox.snoozed": "5000" } }],
      ["t5", { labels: { "inbox.snoozed": "5000" } }],
      ["t6", { labels: { "inbox.snoozed": "500" } }],
      ["t8", { labels: { "inbox.snoozed": "5000" } }],
    ]);
    const pending = { t7: { "inbox.snoozed": "5000", at: 900 } };
    assert.deepEqual(ids("visibleTabs(space.tabs, all, terms, pending, 1000, null)", { space, all, terms, pending }), ["b", "e"]);
    assert.deepEqual(ids("visibleTabs(space.tabs, all, terms, pending, 1000, \"d\")", { space, all, terms, pending }), ["b", "d", "e"]);
    assert.deepEqual(ids("visibleTabs(space.tabs, all, terms, pending, 9000, null)", { space, all, terms, pending }), ["a", "b", "c", "d", "e", "f", "g"]);
  });

  it("hides a tab whose agents are all settled, until one works, needs you or starts a new turn", () => {
    const space = { tabs: [tab("a"), tab("b"), tab("c"), tab("d"), tab("e"), tab("f", true)] };
    const all = [
      agentPane("a", "t1"),
      agentPane("b", "t2"), agentPane("b", "t3"),
      { ...agentPane("c", "t4"), status: "working" },
      agentPane("d", "t5"),
      agentPane("e", "t6"),
      agentPane("f", "t7"),
    ];
    const settled = (turn, at = 100) => ({ labels: { "inbox.settled": `${at}:${turn}` } });
    const terms = new Map([
      ["t1", { ...settled(3), turn: 3 }],
      ["t2", { labels: { "inbox.snoozed": "5000" } }], ["t3", { ...settled(1), turn: 1 }],
      ["t4", { ...settled(2), turn: 2 }],
      ["t5", { ...settled(2), turn: 3 }],
      ["t6", { labels: {}, turn: 0 }],
      ["t7", { ...settled(0), turn: 0 }],
    ]);
    const pending = { t6: { "inbox.settled": "900:0", at: 900 } };
    // a: settled; b: one snoozed, one settled; c: works again; d: a newer turn; e: just settled; f: in view, parked.
    assert.deepEqual(ids("visibleTabs(space.tabs, all, terms, pending, 1000, null)", { space, all, terms, pending }), ["c", "d"]);
    assert.deepEqual(ids("visibleTabs(space.tabs, all, terms, pending, 1000, \"f\")", { space, all, terms, pending }), ["c", "d", "f"]);
  });

  describe("a parked tab in view", () => {
    const live = new Set(["a", "b", "p"]);
    const step = (prev, focused, parked, ask = null, alive = live) => evaluate("revealStep(prev, focused, alive, parked, ask, 10000)", { prev, focused, alive, parked, ask });

    it("goes when the last agent left in view is parked", () => {
      const viewing = step(step(null, "a", false), "a", false);
      assert.equal(step(viewing, "a", true).revealed, null);
    });

    it("goes when the last other agent closes and focus falls on a parked tab", () => {
      const viewing = step(step(null, "x", false, null, new Set(["x", "p"])), "x", false, null, new Set(["x", "p"]));
      assert.equal(step(viewing, "p", true, null, new Set(["p"])).revealed, null);
    });

    it("stays gone when the selected project changes but focus does not", () => {
      const fallen = step(step(null, "a", false), "a", true);
      assert.equal(step(fallen, "a", true).revealed, null);
    });

    it("stays when the agents list opened it, even with focus already there", () => {
      const fallen = step(step(null, "p", false), "p", true);
      const opened = step(fallen, "p", true, { tab: "p", at: 9500 });
      assert.equal(opened.revealed, "p");
      assert.equal(step(opened, "p", true, { tab: "p", at: 9500 }).revealed, "p");
    });

    it("stays when focus moved to it from a tab still open", () => {
      const viewing = step(step(null, "a", false), "a", false);
      assert.equal(step(viewing, "p", true).revealed, "p");
    });

    it("hands focus to the bar's neighbour when it is put away", () => {
      const before = { ids: ["a", "p", "b"], active: "p" };
      assert.equal(evaluate("awayStep(before, 'p', shown).id", { before, shown: [tab("a"), tab("b")] }), "b");
      assert.equal(evaluate("awayStep(before, 'p', shown).id", { before, shown: [tab("a")] }), "a");
      assert.equal(evaluate("awayStep(before, 'p', shown)", { before, shown: [] }), null);
      assert.equal(evaluate("awayStep(before, 'b', shown)", { before, shown: [tab("b")] }), null);
    });

    it("ignores an old request to open it", () => {
      const fallen = step(step(null, "p", false), "p", true);
      assert.equal(step(fallen, "p", true, { tab: "p", at: 1000 }).revealed, null);
    });
  });

  it("numbers and steps through the tabs the bar shows", () => {
    const tabs = [tab("a"), tab("c", true), tab("e")];
    assert.equal(evaluate('tabFor("select-2", tabs).id', { tabs }), "c");
    assert.equal(evaluate('tabFor("select-4", tabs)', { tabs }), null);
    assert.equal(evaluate('tabFor("next", tabs).id', { tabs }), "e");
    assert.equal(evaluate('tabFor("prev", tabs).id', { tabs }), "a");
    assert.equal(evaluate('tabFor("next", [tabs[2], tabs[1]]).id', { tabs }), "e");
    assert.equal(evaluate('tabFor("other", tabs)', { tabs }), null);
  });

  it("moves one tab per wheel notch, and one per stretch of a touchpad swipe", () => {
    const steps = (events) => {
      const swipe = { acc: 0, steps: 0, at: 0, last: 0 };
      return events.map(([e, now]) => evaluate("wheelStep(swipe, e, now)", { swipe, e, now }));
    };
    assert.deepEqual(steps([[{ delta_lines: { y: 1 } }, 1000], [{ delta_lines: { y: -1 } }, 1001], [{ delta_lines: { y: 0 } }, 1002]]), ["prev", "next", null]);
    // Small moves add up to one tab; the rest of the swipe needs 60 px a tab, at most one per 100 ms.
    const swipe = [5, 5, 5, 5, 20, 20, 20, 20].map((y, i) => [{ delta: { y }, touch_phase: "moved" }, 1000 + i * 30]);
    assert.deepEqual(steps(swipe), [null, null, null, "prev", null, null, null, "prev"]);
    // A pause starts a new gesture.
    assert.deepEqual(steps([[{ delta: { y: -25 } }, 1000], [{ delta: { y: -25 } }, 1500]]), ["next", "next"]);
  });

  it("shows the selected project's tabs from every space and machine, with the focused one active", () => {
    const spaces = [
      { id: "sp1", active: true, tabs: [{ id: "a", active: true }, { id: "b" }] },
      { id: "sp2", tabs: [{ id: "c", active: true }] },
      { id: "vps/sp1", machine: "vps", tabs: [{ id: "vps/d", active: true }, { id: "vps/e" }] },
    ];
    const all = [
      { tab: "a", terminal: "t1" }, { tab: "b", terminal: "t2" }, { tab: "c", terminal: "t3" },
      { tab: "vps/d", terminal: "vps/t4" }, { tab: "vps/e", terminal: "vps/t5" },
    ];
    const terms = new Map([
      ["t2", { address: "t2", labels: { project: "github.com/o/x" } }],
      ["vps/t4", { address: "vps/t4", labels: { project: "github.com/o/x" } }],
      ["vps/t5", { address: "vps/t5", labels: { project: "github.com/o/deleted" } }],
    ]);
    const projects = [{ id: "github.com/o/x", name: "x" }, { id: "github.com/o/deleted", name: "d", deleted: true }];
    const pending = { t3: { project: "github.com/o/x", at: 900 } };
    const bar = (selected, focused) => JSON.parse(evaluate("JSON.stringify(projectBarTabs(spaces, all, terms, projects, selected, focused, pending, 1000))", { spaces, all, terms, projects, pending, selected, focused }))
      .map((t) => [t.id, t.space, t.active]);
    // Each space keeps its own active tab: only the focused one counts.
    assert.deepEqual(bar("github.com/o/x", "vps/d"), [["b", "sp1", false], ["c", "sp2", false], ["vps/d", "vps/sp1", true]]);
    // A tab labelled with a deleted project is in Scratch; an unknown selection falls back to Scratch.
    assert.deepEqual(bar("general", "a"), [["a", "sp1", true], ["vps/e", "vps/sp1", false]]);
    assert.deepEqual(bar("github.com/o/deleted", "a"), bar("general", "a"));
  });

  it("turns the main stack to the start page while the project has no tab, asking once", () => {
    const ran = [];
    const shared = {};
    const tabs = loadMods(["agent-tabs/projects.js", "agent-tabs/main.js"], {
      run: (...args) => { ran.push(args); }, setShared: (key, value) => { shared[key] = value; },
    });
    const view = tabs("Object.create(Tabs.prototype)");
    const stack = (active) => ({ id: "main-stack", type: "stack", active, children: [{ id: "main" }, { id: "project-start" }] });
    const sync = (node, want, now) => tabs("view.syncMain(node, want, now)", { view, node, want, now });
    sync(stack("main"), "project-start", 1000);
    sync(stack("main"), "project-start", 1500);
    assert.deepEqual(JSON.parse(JSON.stringify(ran)), [["layout.select", { stack: "main-stack", child: "project-start" }]]);
    assert.equal(shared["projects.start-shown"], 1000);
    // The layout caught up; a new tab turns it back, without marking a turn to the page.
    sync(stack("project-start"), "project-start", 1600);
    sync(stack("project-start"), "main", 1700);
    assert.deepEqual(JSON.parse(JSON.stringify(ran[1])), ["layout.select", { stack: "main-stack", child: "main" }]);
    assert.equal(shared["projects.start-shown"], 1000);
    // A layout without the stack, or without that child, is left alone.
    sync(null, "project-start", 2000);
    sync({ id: "main-stack", children: [{ id: "main" }] }, "project-start", 2000);
    assert.equal(ran.length, 2);
  });

  it("counts a tab opened from the start page in the project once the sidebar labels it", () => {
    const store = loadMods(["projects/membership.js", "projects/store.js"]);
    const before = [{ tab: "a", terminal: "t1" }];
    const after = [...before, { tab: "new", terminal: "t2" }];
    const fresh = store("freshTerminals(seen, ready, after)", { seen: new Set(["t1"]), ready: new Set([null]), after });
    const writes = JSON.parse(store('JSON.stringify(autoLabels(fresh, after, () => "", "github.com/o/x"))', { fresh, after }));
    assert.deepEqual(writes, [{ address: "t2", project: "github.com/o/x" }]);
    const spaces = [{ id: "sp1", tabs: [{ id: "a", active: true }, { id: "new" }] }];
    const projects = [{ id: "github.com/o/x", name: "x" }];
    const child = (pending) => evaluate('mainChild(projectBarTabs(spaces, after, new Map(), projects, "github.com/o/x", "a", pending, 1000))', { spaces, after, projects, pending });
    assert.equal(child(null), "project-start");
    assert.equal(child({ t2: { project: "github.com/o/x", at: 900 } }), "main");
  });

  it("gives an agent's tab the agent's own menu, and other tabs the tab menu", () => {
    const store = {}, ran = [], overlays = [];
    const all = [agentPane("a", "t1"), { tab: "b", terminal: "t2", program: { shell: true } }];
    const menu = loadMods(["agent-tabs/projects.js", "agent-tabs/main.js"], {
      panes: () => all, setShared: (k, v) => { store[k] = v; }, run: (...a) => ran.push(a), openOverlay: (o) => overlays.push(o),
    });
    menu('tabMenu({ id: "a", space: "s1" })');
    assert.equal(store["agent-list.action"].kind, "menu");
    assert.equal(store["agent-list.action"].address, "t1");
    assert.deepEqual(JSON.parse(JSON.stringify(ran)), [["agent-list.act"]]);
    assert.equal(overlays.length, 0);
    menu('tabMenu({ id: "b", space: "s1" })');
    assert.equal(overlays[0].mod, "menu-org");
    assert.deepEqual(JSON.parse(JSON.stringify(overlays[0].props)), { tab: "tab", target: { id: "b", space: "s1" } });
  });

  it("starts with no remembered panels when the saved value is corrupt", () => {
    assert.equal(evaluate('JSON.stringify(savedObject("{oops"))'), "{}");
    assert.equal(evaluate('JSON.stringify(savedObject("[1]"))'), "{}");
    assert.equal(evaluate("JSON.stringify(savedObject(null))"), "{}");
    assert.equal(evaluate('JSON.stringify(savedObject("{\\"sp1\\":\\"files\\"}"))'), '{"sp1":"files"}');
  });
  it("shows the bar's neighbour when the tab in view closed and focus left the bar", () => {
    const tabs = [{ id: "a" }, { id: "b" }, { id: "c" }];
    const next = (before, focused, live) => evaluate("afterClose(before, focused, new Set(live), tabs)?.id ?? null", { before, focused, live, tabs });
    // b closed and Herdr focused another project's tab: c, the next one, comes up.
    assert.equal(next({ ids: ["a", "b", "c"], active: "b" }, "other", ["a", "c", "other"]), "c");
    // The last one closed: the one before it.
    assert.equal(next({ ids: ["a", "b", "c"], active: "c" }, "other", ["a", "b", "other"]), "b");
    // Herdr already focused a tab in the bar, or the tab in view is still there: nothing to fix.
    assert.equal(next({ ids: ["a", "b", "c"], active: "b" }, "c", ["a", "c"]), null);
    assert.equal(next({ ids: ["a", "b", "c"], active: "b" }, "other", ["a", "b", "c", "other"]), null);
    // The bar's only tab closed, or focus was outside the bar before.
    assert.equal(next({ ids: ["b"], active: "b" }, "other", ["other"]), null);
    assert.equal(next({ ids: ["a"], active: null }, "other", ["other"]), null);
  });
  it("counts a just-opened tab in view as the selected project's until it has a label", () => {
    const panes = [{ tab: "new", terminal: "t1" }, { tab: "old", terminal: "t2" }, { tab: "mod", pane: "p3", mod: "files" }];
    const terms = new Map([["t1", { address: "t1", labels: {} }], ["t2", { address: "t2", labels: {} }]]);
    const pick = (focused, seen, held, now, pending = null) => evaluate("newcomer(focused, panes, terms, pending, seen && new Set(seen), held, now)", { focused, panes, terms, pending, seen, held, now });
    const first = pick("new", ["old"], null, 1000);
    assert.deepEqual(JSON.parse(JSON.stringify(first)), { id: "new", until: 2500 });
    // It holds on later draws, then lapses.
    assert.equal(pick("new", ["old", "new"], first, 2000)?.id, "new");
    assert.equal(pick("new", ["old", "new"], first, 2600), null);
    // Not once it has a label (pending counts), not for a tab seen before, a mod tab, or the first draw.
    assert.equal(pick("new", ["old"], null, 1000, { t1: { project: "x", at: 1000 } }), null);
    assert.equal(pick("old", ["old"], null, 1000), null);
    assert.equal(pick("mod", ["old"], null, 1000), null);
    assert.equal(pick("new", null, null, 1000), null);
    // Its pane arrived a draw after the tab: seen lists tabs with a terminal, so it still counts.
    assert.equal(evaluate('newcomer("late", [], terms, null, new Set(["old"]), null, 1000)', { terms }), null);
    assert.equal(evaluate('newcomer("late", [{ tab: "late", terminal: "t9" }], terms, null, new Set(["old"]), null, 1100)?.id', { terms }), "late");
  });
  it("replays a close across draws, including one that still names the closed tab", () => {
    // Each draw: [focused tab, live tab ids, the project's tabs (shown = these minus hidden)].
    const step = (bar, focused, live, tabs, shown) => JSON.parse(evaluate("JSON.stringify(closeStep(bar, focused, new Set(live), tabs, shown))", { bar, focused, live, tabs, shown }));
    const t = (id, active = false) => ({ id, active });
    let s = step(undefined, "b", ["a", "b", "c", "x"], [t("a"), t("b", true), t("c")], [t("a"), t("b", true), t("c")]);
    assert.deepEqual(s, { neighbour: null, bar: { ids: ["a", "b", "c"], active: "b" } });
    // b closes; one draw still says b is focused.
    s = step(s.bar, "b", ["a", "c", "x"], [t("a"), t("c")], [t("a"), t("c")]);
    assert.deepEqual(s, { neighbour: null, bar: { ids: ["a", "b", "c"], active: "b" } });
    // Herdr then focuses x, another project's tab: c comes up.
    s = step(s.bar, "x", ["a", "c", "x"], [t("a"), t("c")], [t("a"), t("c")]);
    assert.equal(s.neighbour.id, "c");
    // Until tab.select lands, focus still reads x: nothing more happens.
    s = step(s.bar, "x", ["a", "c", "x"], [t("a"), t("c")], [t("a"), t("c")]);
    assert.deepEqual(s, { neighbour: null, bar: { ids: ["a", "c"], active: null } });
    s = step(s.bar, "c", ["a", "c", "x"], [t("a"), t("c", true)], [t("a"), t("c", true)]);
    assert.deepEqual(s, { neighbour: null, bar: { ids: ["a", "c"], active: "c" } });
  });

  it("brings the bar's neighbour up over a parked tab Herdr focused after a close", () => {
    const step = (bar, focused, live, tabs, shown) => JSON.parse(evaluate("JSON.stringify(closeStep(bar, focused, new Set(live), tabs, shown))", { bar, focused, live, tabs, shown }));
    // The bar showed a and b; p is parked (in the project, not shown). b closes and Herdr focuses p.
    const s = step({ ids: ["a", "b"], active: "b" }, "p", ["a", "p"], [{ id: "a" }, { id: "p", active: true }], [{ id: "a" }, { id: "p", active: true }]);
    assert.equal(s.neighbour.id, "a");
  });
  it("paints the active tab in a lone or zoomed pane's program colour, with ink that reads on it", () => {
    const panes = [{ tab: "a", program_background: "#1e1e2e" }, { tab: "b", program_background: "#101010" }, { tab: "b", program_background: "#202020", zoomed: true }, { tab: "c", program_background: "#303030" }, { tab: "c", program_background: null }, { tab: "d", program_background: null }];
    assert.equal(evaluate('sheetColor(panes, "a")', { panes }), "#1e1e2e");
    assert.equal(evaluate('sheetColor(panes, "b")', { panes }), "#202020");
    // Split and not zoomed, or no program colour: the theme's background.
    assert.equal(evaluate('sheetColor(panes, "c")', { panes }), null);
    assert.equal(evaluate('sheetColor(panes, "d")', { panes }), null);
    assert.equal(evaluate('inkOn("#1e1e2e")'), "#ffffff");
    assert.equal(evaluate('inkOn("#f5f5dc")'), "#000000");
    assert.equal(evaluate('mix("#000000", "#ffffff", 0.5)'), "#808080");
  });

  it("lists the tabs scrolled out of view on each side, nearest first", () => {
    const at = (off, view, ids = ["a", "b", "c", "d"], widths = { a: 100, b: 100, c: 100, d: 100 }) =>
      JSON.parse(evaluate("JSON.stringify(hiddenTabs(ids, new Map(Object.entries(widths)), off, view))", { ids, widths, off, view }));
    assert.deepEqual(at(0, 400), { left: [], right: [] });
    assert.deepEqual(at(0, 250), { left: [], right: ["c", "d"] });
    assert.deepEqual(at(200, 200), { left: ["b", "a"], right: [] });
    // A tab cut off at an edge counts as hidden, a rounding pixel doesn't.
    assert.deepEqual(at(150, 200), { left: ["b", "a"], right: ["d"] });
    assert.deepEqual(at(0.6, 399), { left: [], right: [] });
    // Not laid out yet, or a tab not measured yet.
    assert.deepEqual(at(0, 0), { left: [], right: [] });
    assert.equal(at(0, 250, ["a", "new"]), null);
  });
});
