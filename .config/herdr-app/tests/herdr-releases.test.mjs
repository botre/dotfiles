import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadMod, plain, builders, namedTheme } from "./mod-source.mjs";

const CHANGELOG = `# Herdr changelog

## [0.1.22] - 2026-12-30

### New
- **Approved mods show in project spaces.** Pick one from the list.
- Mod commands stop forking the app. More words here.

### Fixed
- **Scrolling no longer freezes on macOS** when mods draw rapidly.
<!-- only macos -->
- A [window](https://x.dev) keeps drawing after sleep.

## [0.1.21] - 2026-12-08

### Fixed
- **Old fix.**
`;

const TAGS = (names) => names.map((name) => ({ name }));

function setup({ store = {}, installedApp = "0.1.21", core = "hc 0.1.23\n", tags = {}, fail = new Set(), dirs = {}, files = {} } = {}) {
  const requests = [];
  const ran = [];
  const tree = (tag) => ({
    mods: [{ name: "agents", sha: tag === "v0.1.22" ? "a2" : "a1" }, { name: "workspace-status", sha: "s1" }],
    layouts: [{ name: "main.json", sha: tag === "v0.1.11" ? "m0" : "m1" }],
  });
  const fetch = async (url) => {
    requests.push(url);
    if (fail.has(url)) return { ok: false, status: 403 };
    const body = (() => {
      let m;
      if ((m = /repos\/herdrdev\/(herdr-\w+)\/tags/.exec(url))) return tags[m[1]] ?? TAGS(["v0.1.21"]);
      if ((m = /contents\/defaults\/(\w+)\?ref=(.+)$/.exec(url))) return tree(m[2])[m[1]];
      if (url.endsWith("/CHANGELOG.md")) return CHANGELOG;
      throw new Error(`unexpected ${url}`);
    })();
    return { ok: true, status: 200, json: async () => body, text: async () => body };
  };
  const evaluate = loadMod("releases", {
    ...builders,
    fetch,
    fs: { readdir: async (path) => dirs[path] ?? [] },
    readTextFile: async (path) => files[path] ?? null,
    appHome: () => "/app",
    updates: () => ({ app: { version: installedApp } }),
    exec: async (cmd, args) => (cmd === "hc" ? { code: 0, stdout: core, stderr: "" } : { code: 0, stdout: "", stderr: "" }),
    run: (...a) => ran.push(a),
    spaces: () => [{ id: "s1", active: true }],
    layout: () => ({ id: "root", children: [{ id: "releases", size: { px: 0 } }] }),
    theme: () => namedTheme,
    HoverCard: { new: () => builders.div() },
    shared: (k) => store[k], setShared: (k, v) => { store[k] = v; },
    window: () => ({ visible: true, platform: "linux" }),
    checking: () => false,
  });
  return { evaluate, requests, ran, store };
}

describe("releases: versions", () => {
  it("compares versions by number, with or without a v", () => {
    const { evaluate } = setup();
    assert.equal(evaluate('newer("v0.1.22", "0.1.21")'), true);
    assert.equal(evaluate('newer("0.1.10", "0.1.9")'), true);
    assert.equal(evaluate('newer("v0.1.21", "0.1.21")'), false);
    assert.equal(evaluate('newer("v0.1.21", null)'), true);
    assert.equal(evaluate('newer("nightly", "0.1.21")'), false);
  });

  it("picks the highest tag, since GitHub doesn't sort them by version", () => {
    const { evaluate } = setup();
    assert.equal(evaluate('latestTag([{ name: "v0.1.9" }, { name: "v0.1.22" }, { name: "v0.1.3" }, { name: "test" }])'), "v0.1.22");
    assert.equal(evaluate("latestTag([])"), null);
  });
});

describe("releases: changelog", () => {
  it("reads one version's date and headlines, leaving out other platforms' items", () => {
    const { evaluate } = setup();
    const s = plain(evaluate("changelogSection(text, 'v0.1.22')", { text: CHANGELOG }));
    assert.equal(s.date, "2026-12-30");
    assert.deepEqual(s.new, ["Approved mods show in project spaces", "Mod commands stop forking the app"]);
    assert.deepEqual(s.fixed, ["A window keeps drawing after sleep"]);
    assert.equal(evaluate("changelogSection(text, 'v0.1.99')", { text: CHANGELOG }), null);
  });

  it("keeps a macOS item when asked for macOS", () => {
    const { evaluate } = setup();
    const s = plain(evaluate("changelogSection(text, '0.1.22', 'macos')", { text: CHANGELOG }));
    assert.equal(s.fixed[0], "Scrolling no longer freezes on macOS");
  });
});

describe("releases: forks", () => {
  it("lists the forks whose upstream changed since their synced version", async () => {
    const { evaluate } = setup();
    const hashes = { "v0.1.22": { "mods/agents": "a2", "mods/workspace-status": "s1", "layouts/main.json": "m1" },
      "v0.1.11": { "mods/agents": "a1", "layouts/main.json": "m0" }, "v0.1.20": { "mods/workspace-status": "s1" } };
    const list = [
      { ours: "agent-list", kind: "mods", upstream: "agents", version: "0.1.11" },
      { ours: "status", kind: "mods", upstream: "workspace-status", version: "0.1.20" },
      { ours: "bjorn", kind: "layouts", upstream: "main", version: "0.1.11" },
    ];
    const out = plain(await evaluate("behind(list, 'v0.1.22', async (v) => hashes[v] ?? {})", { list, hashes }));
    assert.deepEqual(out.map((f) => f.ours), ["agent-list", "bjorn"]);
  });
});

describe("releases: check", () => {
  const forkFiles = {
    dirs: { "/app/mods": ["agent-list", "quota"], "/app/layouts": ["bjorn.json"] },
    files: {
      "/app/mods/agent-list/mod.json": JSON.stringify({ cloned_from: { name: "agents", version: "0.1.11" } }),
      "/app/mods/quota/mod.json": JSON.stringify({ place: "none" }),
      "/app/layouts/bjorn.json": JSON.stringify({ cloned_from: { name: "main", version: "0.1.21" } }),
    },
  };

  it("asks only for tags while everything is current", async () => {
    const { evaluate, requests, store } = setup();
    await evaluate("new Releases()").check();
    assert.equal(requests.length, 2);
    assert.ok(requests.every((u) => u.includes("/tags")));
    assert.equal(store["releases.data"].repos.core.installed, "0.1.23");
    assert.equal(evaluate("pending(d, {}, 'app')", { d: store["releases.data"] }), null);
  });

  it("reads the notes and the lagging forks for a new app release, and caches them by tag", async () => {
    const s = setup({ tags: { "herdr-app": TAGS(["v0.1.21", "v0.1.22"]) }, ...forkFiles });
    await s.evaluate("new Releases()").check();
    const app = s.store["releases.data"].repos.app;
    assert.equal(app.latest, "v0.1.22");
    assert.equal(app.notes.new.length, 2);
    assert.deepEqual(plain(app.behind).map((f) => f.ours), ["agent-list"]);
    const first = s.requests.length;
    await s.evaluate("new Releases()").check();
    assert.equal(s.requests.length - first, 2, "a second check only asks for tags");
  });

  it("keeps the last good result when GitHub refuses", async () => {
    const url = "https://api.github.com/repos/herdrdev/herdr-app/tags?per_page=10";
    const store = { "releases.data": { repos: { app: { latest: "v0.1.22", installed: "0.1.21" } } } };
    const { evaluate } = setup({ store, fail: new Set([url]) });
    await evaluate("new Releases()").check();
    assert.equal(store["releases.data"].repos.app.latest, "v0.1.22");
    assert.equal(store["releases.data"].repos.app.error, "HTTP 403");
  });

  it("shows a new tag even when its changelog can't be read", async () => {
    const url = "https://raw.githubusercontent.com/herdrdev/herdr-core/v0.1.24/CHANGELOG.md";
    const s = setup({ tags: { "herdr-core": TAGS(["v0.1.23", "v0.1.24"]) }, fail: new Set([url]) });
    await s.evaluate("new Releases()").check();
    const core = s.store["releases.data"].repos.core;
    assert.equal(core.latest, "v0.1.24");
    assert.equal(core.notes, null);
    assert.equal(core.error, null);
  });

  it("hides a dismissed release until a newer one", () => {
    const { evaluate } = setup();
    const d = { repos: { app: { latest: "v0.1.22", installed: "0.1.21" } } };
    assert.ok(evaluate("pending(d, {}, 'app')", { d }));
    assert.equal(evaluate("pending(d, { app: 'v0.1.22' }, 'app')", { d }), null);
    assert.ok(evaluate("pending(d, { app: 'v0.1.21' }, 'app')", { d }));
  });
});

describe("releases: bar and port", () => {
  it("takes no room with nothing new, and widens for a release", () => {
    const store = {};
    const s = setup({ store });
    const view = s.evaluate("new Releases()");
    view.render();
    assert.deepEqual(s.ran, []);
    store["releases.data"] = { repos: { app: { latest: "v0.1.22", installed: "0.1.21", behind: [] } } };
    view.render();
    const [cmd, args] = s.ran.at(-1);
    assert.equal(cmd, "layout.resize");
    assert.ok(args.px > 80 && args.px < 160);
  });

  it("starts Claude Code in the dotfiles checkout with a porting prompt, in Scratch", () => {
    const store = { "new-menu.agents": { "": [{ key: "claude", installed: true, run: ["claude"] }] } };
    const s = setup({ store });
    const app = { installed: "0.1.21", latest: "v0.1.22" };
    s.evaluate("new Releases()").port(app, null, [{ ours: "agent-list", kind: "mods", upstream: "agents", version: "0.1.11" }]);
    const [cmd, args] = s.ran[0];
    assert.equal(cmd, "tab.new");
    assert.equal(args.space, "s1");
    assert.equal(args.folder, "/home/test/Development/botre/dotfiles");
    assert.equal(args.name, "Port Herdr 0.1.22");
    assert.equal(args.argv[0], "claude");
    assert.match(args.argv[1], /0\.1\.21 -> 0\.1\.22/);
    assert.match(args.argv[1], /mods\/agent-list \(upstream defaults\/mods\/agents, synced at 0\.1\.11\)/);
    assert.match(args.argv[1], /Do not merge/);
    assert.equal(store["projects.selected"], "general");
  });
});
