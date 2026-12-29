import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadMod, builders, namedTheme } from "./mod-source.mjs";

const TAGS = (names) => names.map((name) => ({ name }));

function setup({ store = {}, installedApp = "0.1.21", core = "hc 0.1.23\n", tags = {}, fail = new Set() } = {}) {
  const requests = [];
  const ran = [];
  const opened = [];
  const fetch = async (url) => {
    requests.push(url);
    if (fail.has(url)) return { ok: false, status: 403 };
    const m = /repos\/herdrdev\/(herdr-\w+)\/tags/.exec(url);
    if (!m) throw new Error(`unexpected ${url}`);
    const body = tags[m[1]] ?? TAGS(["v0.1.21", "v0.1.23"]);
    return { ok: true, status: 200, json: async () => body };
  };
  const evaluate = loadMod("releases", {
    ...builders,
    fetch,
    updates: () => ({ app: { version: installedApp } }),
    exec: async (cmd, args) => {
      if (cmd === "hc") return { code: 0, stdout: core, stderr: "" };
      opened.push([cmd, ...args]);
      return { code: 0, stdout: "", stderr: "" };
    },
    run: (...a) => ran.push(a),
    layout: () => ({ id: "root", children: [{ id: "releases", size: { px: 0 } }] }),
    theme: () => namedTheme,
    shared: (k) => store[k], setShared: (k, v) => { store[k] = v; },
    window: () => ({ visible: true, platform: "linux" }),
    checking: () => false,
  });
  return { evaluate, requests, ran, store, opened };
}

describe("releases: versions", () => {
  it("compares versions by number, with or without a v", () => {
    const { evaluate } = setup();
    assert.equal(evaluate("newer('v0.1.22', '0.1.21')"), true);
    assert.equal(evaluate("newer('0.1.21', 'v0.1.21')"), false);
    assert.equal(evaluate("newer('v0.2.0', '0.1.30')"), true);
    assert.equal(evaluate("newer('v0.1.9', '0.1.10')"), false);
    assert.equal(evaluate("newer('nightly', '0.1.10')"), false);
  });

  it("picks the highest tag, since GitHub doesn't sort them by version", () => {
    const { evaluate } = setup();
    assert.equal(evaluate("latestTag(t)", { t: TAGS(["v0.1.9", "v0.1.22", "nightly", "v0.1.10"]) }), "v0.1.22");
    assert.equal(evaluate("latestTag([])"), null);
  });
});

describe("releases: check", () => {
  it("asks for the two repos' tags and nothing else", async () => {
    const { evaluate, requests, store } = setup({ tags: { "herdr-app": TAGS(["v0.1.21", "v0.1.22"]) } });
    await evaluate("new Releases()").check();
    assert.equal(requests.length, 2);
    assert.ok(requests.every((u) => u.includes("/tags")));
    const { app, core } = store["releases.data"].repos;
    assert.equal(core.installed, "0.1.23");
    assert.equal(evaluate("pending(d, 'core')", { d: store["releases.data"] }), null);
    assert.equal(app.latest, "v0.1.22");
    assert.ok(evaluate("pending(d, 'app')", { d: store["releases.data"] }));
  });

  it("keeps the last good result when GitHub refuses", async () => {
    const url = "https://api.github.com/repos/herdrdev/herdr-app/tags?per_page=10";
    const store = { "releases.data": { repos: { app: { latest: "v0.1.22", installed: "0.1.21" } } } };
    const { evaluate } = setup({ store, fail: new Set([url]) });
    await evaluate("new Releases()").check();
    assert.equal(store["releases.data"].repos.app.latest, "v0.1.22");
    assert.equal(store["releases.data"].repos.app.error, "HTTP 403");
  });
});

describe("releases: bar", () => {
  it("takes no room with nothing new, and widens for a release", () => {
    const store = {};
    const s = setup({ store });
    const view = s.evaluate("new Releases()");
    view.render();
    assert.deepEqual(s.ran, []);
    store["releases.data"] = { repos: { app: { latest: "v0.1.22", installed: "0.1.21" } } };
    view.render();
    const [cmd, args] = s.ran.at(-1);
    assert.equal(cmd, "layout.resize");
    assert.ok(args.px > 80 && args.px < 160);
  });

  it("links each repo's tag page on GitHub", () => {
    const { evaluate } = setup();
    assert.equal(evaluate("tagUrl('app', 'v0.1.22')"), "https://github.com/herdrdev/herdr-app/releases/tag/v0.1.22");
    assert.equal(evaluate("tagUrl('core', 'v0.1.24')"), "https://github.com/herdrdev/herdr-core/releases/tag/v0.1.24");
  });
});
