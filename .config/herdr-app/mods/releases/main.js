// A chip in the status bar when Herdr has a release newer than the one installed.
// The AUR build has Herdr's own updater turned off, so this asks GitHub's tags
// instead: once an hour, two small requests, nothing while the window is hidden.
// A click opens the release's tag page on GitHub.

import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { theme, run, exec, shared, setShared, updates, layout, checking, nextCommand, window } from "herdr";

const NAME = "releases";
const BLOCK = "releases";
const KEY = "releases.data";
const EVERY = 60 * 60 * 1000;
const API = "https://api.github.com/repos/herdrdev";
const REPOS = { app: "herdr-app", core: "herdr-core" };
const LABEL = { app: "Herdr", core: "core" };

const off = () => (shared("mods.off") ?? []).includes(NAME);

// "v0.1.22" or "0.1.22" as numbers; anything else sorts first.
export function semver(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(v ?? ""));
  return m ? m.slice(1).map(Number) : null;
}

export function newer(a, b) {
  const x = semver(a), y = semver(b);
  if (!x) return false;
  if (!y) return true;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

export const bare = (v) => String(v ?? "").replace(/^v/, "");

// The highest version among GitHub's tags, which aren't sorted by version.
export function latestTag(tags) {
  return (tags ?? []).map((t) => t.name).filter(semver).reduce((best, n) => (newer(n, best) ? n : best), null);
}

// The installed versions: the app reports its own, and herdr-core is `hc --version`.
async function installed() {
  const app = updates()?.app?.version ?? null;
  const r = await exec("hc", ["--version"], { timeout: 5000 }).catch(() => null);
  const core = /\d+\.\d+\.\d+/.exec(r?.stdout ?? "")?.[0] ?? null;
  return { app, core };
}

async function get(url) {
  const r = await fetch(url, { headers: { Accept: "application/vnd.github+json", "User-Agent": "herdr-releases" } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

// The repo's newer tag, or null when the installed version is current.
export function pending(data, key) {
  const r = data?.repos?.[key];
  return r?.latest && r.installed && newer(r.latest, r.installed) ? r : null;
}

export const tagUrl = (key, tag) => `https://github.com/herdrdev/${REPOS[key]}/releases/tag/${tag}`;

export default class Releases extends View {
  init(_props, cx) {
    if (checking()) return;
    // Checked often so that a visible window catches up soon after a hidden hour.
    cx.timer.every(60 * 1000, (cx) => {
      if (window()?.visible !== false && Date.now() - (this.tried ?? 0) >= EVERY) this.refresh(cx);
    });
    this.refresh(cx);
    cx.spawn(async (cx) => {
      for (;;) if ((await nextCommand()) === "refresh") this.refresh(cx);
    });
  }

  refresh(cx) {
    if (off() || this.busy) return;
    this.tried = Date.now();
    this.busy = true;
    cx.spawn(async (cx) => {
      try { await this.check(); } finally { this.busy = false; }
      cx.notify();
    });
  }

  async check() {
    const before = shared(KEY) ?? {};
    const have = await installed();
    const repos = {};
    for (const [key, repo] of Object.entries(REPOS)) {
      const old = before.repos?.[key] ?? {};
      try {
        repos[key] = { installed: have[key], latest: latestTag(await get(`${API}/${repo}/tags?per_page=10`)), error: null };
      } catch (e) {
        // Keep what the last good check found.
        repos[key] = { ...old, installed: have[key], error: String(e?.message ?? e) };
      }
    }
    setShared(KEY, { at: Date.now(), repos });
  }

  render() {
    const t = theme();
    const data = shared(KEY);
    const shown = off() ? [] : Object.keys(REPOS).map((k) => [k, pending(data, k)]).filter(([, r]) => r);
    const label = shown.map(([k, r]) => `${LABEL[k]} ${bare(r.latest)}`).join(" · ");
    // The block is as wide as its chip, and takes no room while there's nothing new.
    const want = shown.length ? Math.ceil(label.length * 5.4) + 46 : 0;
    const node = find(layout(), BLOCK);
    // Asked once per width, and asked again if the layout goes back (a reload, say).
    if (node?.size?.px === want) this.asked = null;
    else if (node && this.asked !== want) {
      this.asked = want;
      run("layout.resize", { id: BLOCK, px: want });
    }
    if (!shown.length) return div();
    const open = (key, tag) => exec("xdg-open", [tagUrl(key, tag)]).catch(() => {});
    // The last item in the bar: quota's 14px inset plus 2 make the bar's 16px gap.
    return h_flex().size_full().pl(2).pr(14).gap(6).items_center().justify_end().bg(t.chrome).text_size(12)
      .child(div().size(6).rounded_full().bg(t.accent))
      .children(shown.map(([k, r], i) => h_flex().id(`releases-${k}`).gap(6).items_center().cursor_pointer().text_color(t.muted)
        .hover((s) => s.text_color(t.foreground)).tooltip(`Open ${REPOS[k]} ${bare(r.latest)} on GitHub`)
        .on_click(() => open(k, r.latest))
        .when(i > 0, (el) => el.child(div().text_color(t.dim).child("·")))
        .child(`${LABEL[k]} ${bare(r.latest)}`)
        .when(i === shown.length - 1, (el) => el.child(div().text_color(t.dim).child("↑")))));
  }
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}
