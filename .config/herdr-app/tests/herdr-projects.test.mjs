import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { builders, loadMods, namedTheme, plain } from "./mod-source.mjs";

const evaluate = loadMods(["projects/membership.js", "projects/store.js", "projects/emoji.js", "projects/main.js"]);
const run = (expression, values) => plain(evaluate(`(${expression})`, values));
const mods = (path) => readFileSync(new URL(`../mods/${path}`, import.meta.url), "utf8");

describe("projects", () => {
  it("names a project after its normalised remote", () => {
    const cases = {
      "git@github.com:acme/monorepo.git": "github.com/acme/monorepo",
      "https://github.com/acme/monorepo.git": "github.com/acme/monorepo",
      "https://user:token@GitHub.com/acme/monorepo/": "github.com/acme/monorepo",
      "ssh://git@github.com:22/acme/monorepo.git": "github.com/acme/monorepo",
      "git+ssh://git@gitlab.example.com/group/sub/repo": "gitlab.example.com/group/sub/repo",
      "github.com:org/repo": "github.com/org/repo",
      "/home/me/repo": null,
      "file:///home/me/repo": null,
      "C:/repo": null,
      "": null,
    };
    for (const [url, id] of Object.entries(cases)) assert.equal(evaluate("normalizeRemote(url)", { url }), id, url);
    assert.equal(evaluate('nameOf("github.com/acme/monorepo")'), "monorepo");
  });

  it("merges machines' lists: the newest entry wins and a delete stays as a tombstone", () => {
    const here = [
      { id: "github.com/a/one", name: "One", icon: { emoji: "🚀" }, shown: false, updated_at: 100 },
      { id: "github.com/a/two", name: "Two", icon: {}, shown: true, updated_at: 300 },
    ];
    const there = [
      { id: "github.com/a/one", name: "One renamed", icon: {}, shown: true, updated_at: 200 },
      { id: "github.com/a/two", name: "Two", icon: {}, shown: true, updated_at: 250, deleted: true },
      { id: "github.com/a/three", name: "", updated_at: 50 },
      { id: "general", name: "Not a project", updated_at: 999 },
      { name: "no id" },
    ];
    const merged = run("mergeProjects(here, there)", { here, there });
    assert.deepEqual(merged.map((p) => [p.id, p.name, p.shown, Boolean(p.deleted)]), [
      ["github.com/a/one", "One renamed", true, false],
      ["github.com/a/three", "three", false, false],
      ["github.com/a/two", "Two", true, false],
    ]);
    // A later delete wins and stays, so other machines drop it too.
    const deleted = run('remove(merged, "github.com/a/one", 400)', { merged });
    const again = run("mergeProjects(deleted, there, here)", { deleted, there, here });
    assert.equal(again.find((p) => p.id === "github.com/a/one").deleted, true);
    assert.equal(run("liveProjects(again)", { again }).length, 2);
    // Saving it again brings it back, newer than the tombstone.
    const back = run('upsert(again, "github.com/a/one", { name: "Back" }, 300)', { again });
    assert.deepEqual(run('back.find((p) => p.id === "github.com/a/one")', { back }), { id: "github.com/a/one", name: "Back", icon: {}, shown: false, updated_at: 401 });
  });

  it("writes the merged list only to machines whose file differs", () => {
    const local = [{ id: "github.com/a/one", name: "One", icon: {}, shown: false, updated_at: 10 }];
    const text = evaluate("serialize(local)", { local });
    const reads = [{ machine: null, text }, { machine: "vps", text: null }, { machine: "box", text: "{corrupt" }];
    const plan = run("planSync(reads, local)", { reads, local });
    assert.deepEqual(plan.writes, ["vps", "box"]);
    assert.equal(plan.text, text);
    assert.deepEqual(run('parseStore("{oops")'), []);
  });

  it("lists Scratch, then the shown projects, or else the five most recently active", () => {
    const p = (id, name, shown = false) => ({ id: `github.com/o/${id}`, name, icon: {}, shown, updated_at: 1 });
    const list = [p("a", "Alpha"), p("b", "Bravo"), p("c", "Charlie"), p("d", "Delta"), p("e", "Echo"), p("f", "Foxtrot"), { ...p("g", "Golf"), deleted: true }];
    const active = { "github.com/o/a": 1, "github.com/o/c": 9, "github.com/o/d": 8, "github.com/o/e": 7, "github.com/o/f": 6, "github.com/o/b": 5, "github.com/o/g": 99 };
    const names = (expression, values) => run(expression, values).map((x) => x.name);
    // Sorted by name, so ctrl+N stays put while recency moves.
    assert.deepEqual(names("listedProjects(list, active)", { list, active }), ["Scratch", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot"]);
    const shown = list.map((x) => (x.name === "Alpha" || x.name === "Echo" ? { ...x, shown: true } : x));
    assert.deepEqual(names("listedProjects(shown, active)", { shown, active }), ["Scratch", "Alpha", "Echo"]);
    assert.deepEqual(names('searchProjects(list, "ha")', { list }), ["Alpha", "Charlie"]);
    assert.deepEqual(names('searchProjects(list, "scr")', { list }), ["Scratch"]);
    assert.equal(run('projectFor("select-2", listedProjects(shown, active)).name', { shown, active }), "Alpha");
    assert.equal(run('projectFor("select-9", listedProjects(shown, active))', { shown, active }), null);
  });

  it("puts a tab in the project its terminals are labelled with, else in Scratch", () => {
    const spaces = [
      { id: "sp1", tabs: [{ id: "t1" }, { id: "t2" }, { id: "t3" }] },
      { id: "vps/sp1", machine: "vps", tabs: [{ id: "vps/t1" }, { id: "vps/t2" }] },
    ];
    const panes = [
      { tab: "t1", terminal: "a" }, { tab: "t1", terminal: "b" },
      { tab: "t2", terminal: "c" },
      { tab: "t3", terminal: "d" },
      { tab: "vps/t1", terminal: "vps/a" },
      { tab: "vps/t2", terminal: "vps/b" },
    ];
    const terms = new Map([
      ["b", { address: "b", labels: { project: "github.com/o/x" } }],
      ["d", { address: "d", labels: { project: "github.com/o/gone" } }],
      ["vps/a", { address: "vps/a", labels: { project: "github.com/o/x" } }],
    ]);
    const known = new Set(["github.com/o/x", "github.com/o/y"]);
    // What was just written counts before hc has it.
    const pending = { "vps/b": { project: "github.com/o/y", at: 900 } };
    const map = run("[...tabProjects(spaces, panes, terms, known, pending, 1000)]", { spaces, panes, terms, known, pending });
    assert.deepEqual(map, [["t1", "github.com/o/x"], ["t2", "general"], ["t3", "general"], ["vps/t1", "github.com/o/x"], ["vps/t2", "github.com/o/y"]]);
    const tabs = run('projectTabs(spaces, "github.com/o/x", tabProjects(spaces, panes, terms, known, pending, 1000), "vps/t1")', { spaces, panes, terms, known, pending });
    assert.deepEqual(tabs.map((t) => [t.id, t.space, t.machine, t.active]), [["t1", "sp1", null, false], ["vps/t1", "vps/sp1", "vps", true]]);
  });

  it("labels a new tab with the selected project, and new panes with their tab's", () => {
    const seen = new Set(["a", "b", "c"]);
    const panes = [
      { tab: "old", terminal: "a" },
      { tab: "general", terminal: "b" },
      { tab: "labelled", terminal: "c" },
      { tab: "general", terminal: "split" },
      { tab: "labelled", terminal: "split2" },
      { tab: "new", terminal: "n1" }, { tab: "new", terminal: "n2" },
      { tab: "own", terminal: "n3" },
      { tab: "remote", terminal: "vps/r" },
    ];
    const labels = { c: "github.com/o/x", n3: "github.com/o/z" };
    const labelFor = (address) => labels[address] ?? "";
    // A machine that just connected brings its old terminals: they aren't new.
    const fresh = evaluate("freshTerminals(seen, new Set([null]), panes)", { seen, panes });
    assert.deepEqual([...fresh].sort(), ["n1", "n2", "n3", "split", "split2"]);
    const out = run('autoLabels(fresh, panes, labelFor, "github.com/o/y")', { fresh, panes, labelFor });
    assert.deepEqual(out, [
      { address: "split2", project: "github.com/o/x" },
      { address: "n1", project: "github.com/o/y" },
      { address: "n2", project: "github.com/o/y" },
    ]);
    // In Scratch nothing is written; on the first look nothing is new (existing tabs stay in Scratch).
    assert.deepEqual(run('autoLabels(fresh, panes, labelFor, "general")', { fresh, panes, labelFor }), [{ address: "split2", project: "github.com/o/x" }]);
    assert.equal(evaluate("freshTerminals(null, new Set([null]), panes).size", { panes }), 0);
    // Under All a new tab stays in Scratch, as All is no project.
    assert.deepEqual(run('autoLabels(fresh, panes, labelFor, "all")', { fresh, panes, labelFor }), [{ address: "split2", project: "github.com/o/x" }]);
  });

  it("doesn't take terminals coming back after a reboot for new tabs of the selected project", () => {
    // Herdr drew before core listed its terminals: the first look saw none, the next sees them all.
    const now = 1_000_000_000;
    const panes = [{ tab: "scratch", terminal: "old1" }, { tab: "scratch2", terminal: "old2" }, { tab: "new", terminal: "new1" }, { tab: "bare", terminal: "bare1" }];
    const terms = new Map([
      ["old1", { address: "old1", created_ms: now - 7 * 24 * 3600 * 1000 }],
      ["old2", { address: "old2", created_ms: now - 3 * 60 * 1000 }],
      ["new1", { address: "new1", created_ms: now - 1500 }],
      ["bare1", { address: "bare1" }],
    ]);
    const fresh = evaluate("freshTerminals(new Set(), new Set([null]), panes, terms, now)", { panes, terms, now });
    // Only the one created just now is new, and so is one without a creation time.
    assert.deepEqual([...fresh].sort(), ["bare1", "new1"]);
    const labelled = run('autoLabels(fresh, panes, () => "", "github.com/o/skipr")', { fresh, panes }).map((w) => w.address);
    assert.deepEqual(labelled.sort(), ["bare1", "new1"]);
    // And tabs that come back keep their place.
    const spaces = [{ id: "s", tabs: [{ id: "scratch" }, { id: "scratch2" }, { id: "x" }] }];
    assert.deepEqual(run("tabsToAppend(spaces, panes, fresh, new Set(['x']))", { spaces, panes, fresh }), []);
  });

  it("doesn't take a restored tab for a new one while core hasn't listed its terminal", () => {
    // Herdr has the panes, but core's terminal list is still empty or partial.
    const now = 1_000_000_000;
    const panes = [{ tab: "a", terminal: "old1" }, { tab: "b", terminal: "new1" }];
    const listed = new Map([["new1", { address: "new1", created_ms: now - 1000 }]]);
    assert.equal(evaluate("freshTerminals(new Set(), new Set([null]), panes, new Map(), now).size", { panes, now }), 0);
    assert.deepEqual([...evaluate("freshTerminals(new Set(), new Set([null]), panes, listed, now)", { panes, listed, now })], ["new1"]);
    // Once core lists the old one, its age shows it isn't new.
    const all = new Map([...listed, ["old1", { address: "old1", created_ms: now - 7 * 24 * 3600 * 1000 }]]);
    assert.equal(evaluate("freshTerminals(new Set(['new1']), new Set([null]), panes, all, now).size", { panes, all, now }), 0);
  });

  it("shows every tab under All and stays on All when focus moves", () => {
    const spaces = [{ id: "s1", tabs: [{ id: "t1" }, { id: "t2" }] }, { id: "s2", machine: "vps", tabs: [{ id: "vps/t3" }] }];
    const tabProject = new Map([["t1", "general"], ["t2", "github.com/o/x"], ["vps/t3", "github.com/o/y"]]);
    assert.deepEqual(run('projectTabs(spaces, "all", tabProject, "t2").map((t) => [t.id, t.active])', { spaces, tabProject }), [["t1", false], ["t2", true], ["vps/t3", false]]);
    assert.equal(evaluate('followFocus("t2", "t1", tabProject, new Set(), "all")', { tabProject }), null);
  });

  it("follows focus into another project's tab, but not into a tab that just appeared", () => {
    const tabProject = new Map([["t1", "general"], ["t2", "github.com/o/x"]]);
    const follow = (tab, before, fresh, selected) => evaluate("followFocus(tab, before, tabProject, new Set(fresh), selected)", { tab, before, tabProject, fresh, selected });
    assert.equal(follow("t2", "t1", [], "general"), "github.com/o/x");
    assert.equal(follow("t2", "t2", [], "general"), null);
    assert.equal(follow("t2", "t1", ["t2"], "general"), null);
    assert.equal(follow("t1", "t2", [], "general"), null);
    // Focus that lands in another project because the tab in view closed stays put.
    assert.equal(evaluate('followFocus("t2", "gone", tabProject, new Set(), "general", new Set(["t1", "t2"]))', { tabProject }), null);
    assert.equal(evaluate('followFocus("t2", "t1", tabProject, new Set(), "general", new Set(["t1", "t2"]))', { tabProject }), "github.com/o/x");
    assert.equal(evaluate('tabToShow([{ id: "a" }, { id: "b" }], "b").id'), "b");
    assert.equal(evaluate('tabToShow([{ id: "a" }, { id: "b" }], "gone").id'), "a");
  });

  it("moves a tab that just opened to the end of its space, once", () => {
    const spaces = [{ id: "s1", tabs: [{ id: "a" }, { id: "new" }, { id: "b" }] }, { id: "s2", tabs: [{ id: "c" }, { id: "last" }] }];
    const panes = [{ tab: "a", terminal: "t1" }, { tab: "new", terminal: "t2" }, { tab: "new", terminal: "t3" }, { tab: "b", terminal: "t4" }, { tab: "c", terminal: "t5" }, { tab: "last", terminal: "t6" }];
    const append = (fresh, seen) => run("tabsToAppend(spaces, panes, new Set(fresh), seen && new Set(seen))", { spaces, panes, fresh, seen });
    assert.deepEqual(append(["t2", "t3", "t6"], ["a", "b", "c"]), [{ id: "new", index: 3 }]);
    // A split in a tab that was there before, the first look, and nothing new: no move.
    assert.deepEqual(append(["t4"], ["a", "b", "c", "new", "last"]), []);
    assert.deepEqual(append(["t2"], null), []);
    assert.deepEqual(append([], ["a"]), []);
    // Two new tabs in one space at once: a machine coming back, so its order stays.
    assert.deepEqual(append(["t1", "t2", "t4"], ["c", "last"]), []);
  });

  // The sidebar's observe() over a run of draws, with Herdr's lists as each draw finds them.
  function sidebar(selected) {
    const host = { spaces: [], panes: [], terminals: [], focus: null };
    const store = { "projects.selected": selected, "projects.list": [{ id: "github.com/o/x", name: "X" }] };
    const ran = [], labelled = [];
    const load = loadMods(["projects/membership.js", "projects/store.js", "projects/emoji.js", "projects/main.js"], {
      spaces: () => host.spaces, panes: () => host.panes, terminals: () => host.terminals, agents: () => [], machines: () => [],
      focused: () => ({ tab: host.focus }), shared: (k) => store[k], setShared: (k, v) => { store[k] = v; },
      run: (...args) => ran.push(plain(args)), hc: async (args) => { labelled.push(plain(args)); return { code: 0 }; }, notify() {},
    });
    const view = load(`Object.assign(Object.create(Projects.prototype), { projects: shared("projects.list"), seen: null, seenTabs: null, unlisted: new Map(), readyBefore: new Set([null]), focusedTab: undefined, seq: new Map() })`);
    const draw = (next) => { Object.assign(host, next); view.observe({ spawn: (f) => f() }); };
    return { draw, ran, labelled, store };
  }
  const tabsOf = (...ids) => [{ id: "s1", active: true, tabs: ids.map((id) => ({ id })) }];
  const panesOf = (...ids) => ids.map((id) => ({ tab: id, terminal: `k-${id}` }));
  const listed = (id, project, age = 7 * 24 * 3600 * 1000) => ({ address: `k-${id}`, created_ms: Date.now() - age, labels: project ? { project } : {} });

  it("keeps a new tab in the selected project and last, when its pane comes before its terminal", () => {
    const { draw, ran, labelled, store } = sidebar("github.com/o/x");
    const old = [listed("a", "github.com/o/x"), listed("b")];
    draw({ spaces: tabsOf("a", "b"), panes: panesOf("a", "b"), terminals: old, focus: "a" });
    // Herdr opens it beside the tab in view; core lists its terminal two draws later.
    draw({ spaces: tabsOf("a", "new", "b"), panes: panesOf("a", "new", "b"), focus: "new" });
    draw({});
    assert.equal(store["projects.selected"], "github.com/o/x");
    draw({ terminals: [...old, listed("new", null, 100)] });
    assert.equal(store["projects.selected"], "github.com/o/x");
    assert.deepEqual(labelled, [["label", "k-new", "project=github.com/o/x"]]);
    assert.deepEqual(ran, [["tab.move", { id: "new", index: 3 }]]);
    draw({});
    assert.equal(ran.length, 1);
  });

  it("leaves restored tabs in their projects and places when panes come before terminals", () => {
    const { draw, ran, labelled, store } = sidebar("general");
    draw({});
    draw({ spaces: tabsOf("a", "b"), panes: panesOf("a", "b"), focus: "a" });
    draw({ terminals: [listed("a", "github.com/o/x"), listed("b")] });
    assert.deepEqual(labelled, []);
    assert.deepEqual(ran, []);
    // The tab in view is followed into its own project once its label is known.
    assert.equal(store["projects.selected"], "github.com/o/x");
  });

  it("stops waiting for a terminal core never lists", () => {
    const waiting = (now) => run("[...undecidedTabs(unlistedTerminals(new Map([['t1', 1000]]), new Set([null]), panes, new Map(), now), panes, now)]", { panes: [{ tab: "a", terminal: "t1" }, { tab: "b", terminal: "vps/t2" }, { tab: "c", mod: "files" }], now });
    // Only on machines that can be read.
    assert.deepEqual(waiting(1500), ["a"]);
    assert.deepEqual(waiting(3000), []);
  });

  it("counts a project's agents and status as the tab bar shows them, without parked or snoozed ones", () => {
    const sp = [{ id: "s1", tabs: [{ id: "work" }, { id: "parked" }, { id: "shell" }] }];
    const ps = [
      { tab: "work", terminal: "t1", program: { agent: true }, status: "working" },
      { tab: "parked", terminal: "t2", program: { agent: true }, status: "idle" },
      { tab: "shell", terminal: "t3", program: { shell: true } },
    ];
    const terms = new Map([["t1", { labels: {} }], ["t2", { turn: 3, labels: { "inbox.settled": "1000:3" } }], ["t3", { labels: {} }]]);
    const tabProject = new Map([["work", "general"], ["parked", "github.com/o/x"], ["shell", "github.com/o/x"]]);
    const running = [{ address: "t1", tab: "work", status: "working" }, { address: "t2", tab: "parked", status: "idle" }];
    const live = { sp, ps, terms, tabProject, running, pending: null, now: 5000 };
    sp[0].tabs.forEach((tab) => Object.assign(tab, { status: ps.find((p) => p.tab === tab.id).status ?? null }));
    assert.deepEqual(run('projectSummary("github.com/o/x", live)', { live }), { status: null, count: 0 });
    assert.deepEqual(run('projectSummary("all", live)', { live }), { status: "working", count: 1 });
  });

  it("records activity at most once a minute per project", () => {
    const active = { "github.com/o/x": 1000 };
    assert.equal(evaluate('touchActive(active, ["github.com/o/x", "general"], 30000) === active', { active }), true);
    assert.deepEqual(run('touchActive(active, ["github.com/o/x", "github.com/o/y"], 70000)', { active }), { "github.com/o/x": 70000, "github.com/o/y": 70000 });
    assert.deepEqual(active, { "github.com/o/x": 1000 });
  });

  it("reads icons, favicon sources and worktree folders", () => {
    assert.deepEqual(run('iconFrom(" https://example.com ")'), { favicon: "https://example.com" });
    assert.deepEqual(run('iconFrom("🚀")'), { emoji: "🚀" });
    assert.deepEqual(run('iconFrom("")'), {});
    assert.equal(evaluate('faviconSource("https://example.com/app?x=1")'), "https://example.com/favicon.ico");
    assert.equal(evaluate('faviconSource("https://cdn.x.io/logo.PNG")'), "https://cdn.x.io/logo.PNG");
    assert.equal(evaluate('faviconSource("javascript:alert(1)")'), null);
    assert.match(evaluate('faviconBase("https://example.com")'), /^[0-9a-f]{8}$/);
    assert.equal(evaluate('faviconBase("https://example.com")'), evaluate('faviconBase("https://example.com/")'));
    assert.equal(evaluate('faviconBase("ftp://x")'), null);
  });

  it("keeps every mod's copy of membership.js identical", () => {
    const source = mods("projects/membership.js");
    assert.equal(mods("agent-tabs/projects.js"), source);
    assert.equal(mods("agent-list/projects.js"), source);
    assert.equal(mods("project-suggest/projects.js"), source);
    assert.equal(mods("back-forward/projects.js"), source);
  });

  it("binds ctrl+1..9 to projects and leaves the other keys", () => {
    const keys = JSON.parse(readFileSync(new URL("../keys.json", import.meta.url), "utf8")).global;
    for (let n = 1; n <= 9; n++) {
      assert.equal(keys[`ctrl-${n}`], `projects.select-${n}`);
      assert.equal(keys[`alt-${n}`], `agent-tabs.select-${n}`);
    }
    assert.equal(keys["ctrl-0"], "app.zoom_reset");
  });
});

describe("projects: agent count", () => {
  it("counts agents in the project's tabs, not its tabs", async () => {
    const { projectAgents } = await import("../mods/projects/membership.js");
    const tabs = [{ id: "tb1" }, { id: "tb2" }, { id: "tb3" }];
    const agents = [{ tab: "tb1" }, { tab: "tb2" }, { tab: "tb9" }];
    assert.equal(projectAgents(agents, tabs), 2);
  });
});

describe("projects: shortcut labels", () => {
  it("labels key bindings as Herdr 0.1.19 does, on Linux and macOS", () => {
    const label = (keys, mac = false) => evaluate("formatShortcut(keys, mac)", { keys, mac });
    assert.equal(label("ctrl-shift-t"), "Ctrl ⇧ T");
    assert.equal(label("ctrl-shift-t", true), "⌃⇧T");
    assert.equal(label("alt-shift-left"), "Alt ⇧ Left");
    assert.equal(label("ctrl--"), "Ctrl -");
    assert.equal(label("secondary-k", true), "⌘K");
    assert.equal(label("f2"), "F2");
    assert.equal(label(""), "");
    assert.equal(label(undefined), "");
  });

  it("keeps the forked menus' and status bar's copies of the formatter identical", () => {
    const formatter = (path) => mods(path).match(/^(?:export )?(function formatShortcut\(.*?^\})/ms)?.[1];
    const source = formatter("projects/membership.js");
    assert.ok(source);
    for (const path of ["menu-org/main.js", "new-menu-org/main.js", "status/main.js"]) assert.equal(formatter(path), source, path);
  });
});

describe("projects: favicon from a site", () => {
  it("finds a page's icons, SVG first and the opaque apple-touch one last, with hrefs made absolute", async () => {
    const { iconCandidates } = await import("../mods/projects/store.js");
    const html = `<head>
      <link href="https://cdn.example.com/a/icon.png" rel="shortcut icon" type="image/x-icon"/>
      <link rel='apple-touch-icon' href="/touch.png">
      <link rel="icon" href="favicon.svg">
      <link rel="mask-icon" href="/mask.svg">
      <link rel="stylesheet" href="/x.css">
      <link rel="icon" href="data:image/png;base64,AAAA"></head>`;
    assert.deepEqual(iconCandidates(html, "https://www.example.com/en/"), [
      "https://www.example.com/en/favicon.svg",
      "https://cdn.example.com/a/icon.png",
      "https://www.example.com/favicon.ico",
      "https://www.example.com/touch.png",
    ]);
  });

  it("resolves a protocol-relative icon against the page's scheme", async () => {
    const { iconCandidates } = await import("../mods/projects/store.js");
    assert.deepEqual(iconCandidates("<link rel=icon href=//cdn.x.io/i.ico>", "http://a.b"), ["http://cdn.x.io/i.ico", "http://a.b/favicon.ico"]);
  });

  it("tries a declared favicon only once before the touch icon", async () => {
    const { iconCandidates } = await import("../mods/projects/store.js");
    assert.deepEqual(iconCandidates('<link rel="icon" href="/favicon.ico" sizes="any"/><link rel="apple-touch-icon" href="/apple-touch-icon.png"/>', "https://example.org"),
      ["https://example.org/favicon.ico", "https://example.org/apple-touch-icon.png"]);
  });

  it("falls back to favicon.ico when the page declares no usable icons", async () => {
    const { iconCandidates } = await import("../mods/projects/store.js");
    assert.deepEqual(iconCandidates('<link rel="icon" href="data:image/png;base64,AAAA">', "https://example.org/deep/page"),
      ["https://example.org/favicon.ico"]);
  });

  it("rejects a page address without an HTTP origin", async () => {
    const { iconCandidates } = await import("../mods/projects/store.js");
    assert.deepEqual(iconCandidates('<link rel="icon" href="/icon.svg">', "file:///tmp/page.html"), []);
  });

  it("reads an image extension from a URL", async () => {
    const { imageExt } = await import("../mods/projects/store.js");
    assert.equal(imageExt("https://x.io/logo.JPEG?v=2"), "jpg");
    assert.equal(imageExt("https://www.example.com/"), null);
  });

  it("searches emoji by name and keyword, and offers popular ones before a search", () => {
    assert.equal(run('searchEmoji("")').length, 24);
    assert.equal(run('searchEmoji("rocket")')[0], "🚀");
    assert.equal(run('searchEmoji("money bag")')[0], "💰");
    assert.ok(run('searchEmoji("space")').includes("🚀"));
    assert.deepEqual(run('searchEmoji("zzqx")'), []);
  });

  it("shows 24 emoji under the icon field", () => {
    const field = (v) => ({ v, value() { return this.v; } });
    const render = loadMods(["projects/membership.js", "projects/store.js", "projects/emoji.js", "projects/main.js"], {
      ...builders, Input: { new: () => builders.div() }, theme: () => namedTheme, shared: () => undefined, machines: () => [], home: () => "/h",
    });
    const dialog = JSON.stringify(render("Object.assign(Object.create(Projects.prototype), { fields, machine: null }).renderDialog({ dialog: \"create\" })",
      { fields: [field(""), field("/x"), field("")] }).calls);
    assert.equal(dialog.match(/pd-emoji-\d+/g).length, 24);
  });
});
