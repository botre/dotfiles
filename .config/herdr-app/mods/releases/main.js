// A chip in the status bar when Herdr has a release newer than the one installed.
// The AUR build has Herdr's own updater turned off, so this asks GitHub's tags
// instead: once an hour, two small requests, nothing while the window is hidden.
// Its card lists what the release brings and which of our forked mods changed
// upstream since we last synced them, and Port starts an agent that ports them.

import { View, div } from "gpui-kit";
import { h_flex, v_flex, HoverCard } from "gpui-base";
import { theme, run, exec, appHome, home, readTextFile, shared, setShared, updates, layout, spaces, checking, nextCommand, window } from "herdr";
import * as fs from "fs/promises";

const NAME = "releases";
const BLOCK = "releases";
const KEY = "releases.data";
// The latest version of each repo the person dismissed; the chip comes back for a newer one.
const DISMISSED = "releases.dismissed";
// What a tag brings never changes, so its notes and folder hashes are cached for good.
const CACHE = "releases.cache";
const EVERY = 60 * 60 * 1000;
const API = "https://api.github.com/repos/herdrdev";
const RAW = "https://raw.githubusercontent.com/herdrdev";
const REPOS = { app: "herdr-app", core: "herdr-core" };
const LABEL = { app: "Herdr", core: "core" };
const HEADLINES = 4;
// The checkout an agent ports into, as the README's "Following Herdr's default" describes.
const DOTFILES = () => `${home()}/Development/botre/dotfiles`;
const GENERAL = "general";
const PROJECT_SELECTED = "projects.selected";
const KNOWN_AGENTS = "new-menu.agents";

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

// One version's section of a changelog: its date and the headlines under New and
// Fixed. An item marked for another platform (`<!-- only macos -->` after it) is left out.
export function changelogSection(text, version, platform = "linux") {
  const lines = String(text ?? "").split("\n");
  const start = lines.findIndex((l) => l.startsWith(`## [${bare(version)}]`));
  if (start < 0) return null;
  const date = /\]\s*-\s*(\d{4}-\d{2}-\d{2})/.exec(lines[start])?.[1] ?? null;
  const out = { version: bare(version), date, new: [], fixed: [] };
  let group = null;
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("## ")) break;
    if (/^### New/i.test(line)) group = out.new;
    else if (/^### Fixed/i.test(line)) group = out.fixed;
    else if (line.startsWith("### ")) group = null;
    else if (group && line.startsWith("- ")) group.push(headline(line.slice(2)));
    else if (group?.length) {
      const only = /<!--\s*only\s+(\w+)\s*-->/.exec(line)?.[1];
      if (only && only.toLowerCase() !== platform) group.pop();
    }
  }
  return out;
}

// An item's bold lead, else its first sentence, without Markdown.
export function headline(item) {
  const bold = /^\*\*(.+?)\*\*/.exec(item)?.[1];
  const text = (bold ?? item.split(/(?<=\.)\s/)[0])
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[*`]/g, "").trim();
  return text.replace(/\.$/, "");
}

// Our forks of Herdr's defaults: each mod.json and layout with a `cloned_from`.
async function forks() {
  const root = appHome();
  const read = async (path) => { try { return JSON.parse((await readTextFile(path)) ?? "null"); } catch { return null; } };
  const list = [];
  for (const name of (await fs.readdir(`${root}/mods`).catch(() => [])).sort()) {
    const from = (await read(`${root}/mods/${name}/mod.json`))?.cloned_from;
    if (from?.name && from?.version) list.push({ ours: name, kind: "mods", upstream: from.name, version: from.version });
  }
  for (const file of (await fs.readdir(`${root}/layouts`).catch(() => [])).filter((f) => f.endsWith(".json")).sort()) {
    const from = (await read(`${root}/layouts/${file}`))?.cloned_from;
    if (from?.name && from?.version) list.push({ ours: file.replace(/\.json$/, ""), kind: "layouts", upstream: from.name, version: from.version });
  }
  return list;
}

// The forks whose upstream folder or file differs between the version we synced
// and `latest`. `hashes(version)` gives { "mods/agents": sha, "layouts/main.json": sha }.
export async function behind(list, latest, hashes) {
  const out = [];
  const head = await hashes(latest);
  for (const f of list) {
    const path = f.kind === "mods" ? `mods/${f.upstream}` : `layouts/${f.upstream}.json`;
    const then = (await hashes(`v${bare(f.version)}`))[path];
    if (head[path] && then !== head[path]) out.push(f);
  }
  return out;
}

// The installed versions: the app reports its own, and herdr-core is `hc --version`.
async function installed() {
  const app = updates()?.app?.version ?? null;
  const r = await exec("hc", ["--version"], { timeout: 5000 }).catch(() => null);
  const core = /\d+\.\d+\.\d+/.exec(r?.stdout ?? "")?.[0] ?? null;
  return { app, core };
}

async function get(url, as = "json") {
  const r = await fetch(url, { headers: { Accept: as === "json" ? "application/vnd.github+json" : "text/plain", "User-Agent": "herdr-releases" } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return as === "json" ? r.json() : r.text();
}

// What the card shows for one repo with a newer tag; null when it's current.
export function pending(data, dismissed, key) {
  const r = data?.repos?.[key];
  if (!r?.latest || !r.installed || !newer(r.latest, r.installed)) return null;
  if (dismissed?.[key] && !newer(r.latest, dismissed[key])) return null;
  return r;
}

// The prompt for the porting agent, following the README's "Following Herdr's default".
export function portPrompt(app, core, lagging) {
  const lines = ["Herdr has a new release. Port what applies to our mods, following .config/herdr-app/mods/README.md (Following Herdr's default)."];
  if (app) lines.push(`herdr-app: ${app.installed} -> ${bare(app.latest)}.`);
  if (core) lines.push(`herdr-core: ${core.installed} -> ${bare(core.latest)}. Check the hc commands and labels our mods use still behave.`);
  if (lagging.length) {
    lines.push("Forks whose upstream changed since their cloned_from version:");
    for (const f of lagging) lines.push(`- ${f.kind}/${f.ours} (upstream defaults/${f.kind}/${f.upstream}, synced at ${f.version})`);
  }
  lines.push("Diff herdrdev/herdr-app defaults/ between each recorded version and the new tag, port what applies, keep our tweaks on top, bump cloned_from, run the tests, and open a PR. Do not merge it.");
  return lines.join("\n");
}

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
        const latest = latestTag(await get(`${API}/${repo}/tags?per_page=10`));
        repos[key] = { ...old, installed: have[key], latest, error: null };
        // The chip doesn't wait on the notes: without them the card shows the versions alone.
        if (latest && newer(latest, have[key])) repos[key].notes = await this.notes(repo, latest).catch(() => old.notes ?? null);
      } catch (e) {
        // Keep what the last good check found.
        repos[key] = { ...old, installed: have[key], error: String(e?.message ?? e) };
      }
    }
    const app = repos.app;
    if (app?.latest && newer(app.latest, app.installed)) {
      app.behind = await behind(await forks(), app.latest, (v) => this.hashes(v)).catch(() => app.behind ?? []);
    }
    setShared(KEY, { at: Date.now(), repos });
  }

  // Cached per tag, since a tag's contents never change.
  async cached(key, load) {
    const cache = shared(CACHE) ?? {};
    if (cache[key] !== undefined) return cache[key];
    const value = await load();
    setShared(CACHE, { ...(shared(CACHE) ?? {}), [key]: value });
    return value;
  }

  notes(repo, tag) {
    return this.cached(`notes:${repo}@${tag}`, async () =>
      changelogSection(await get(`${RAW}/${repo}/${tag}/CHANGELOG.md`, "text"), tag));
  }

  hashes(tag) {
    return this.cached(`tree:${tag}`, async () => {
      const out = {};
      for (const kind of ["mods", "layouts"]) {
        for (const e of await get(`${API}/herdr-app/contents/defaults/${kind}?ref=${tag}`)) out[`${kind}/${e.name}`] = e.sha;
      }
      return out;
    });
  }

  port(app, core, lagging) {
    const folder = DOTFILES();
    const claude = (shared(KNOWN_AGENTS)?.[""] ?? []).find((a) => a.key === "claude" && a.installed)?.run ?? ["claude"];
    const space = spaces().find((s) => !s.machine && s.active) ?? spaces().find((s) => !s.machine);
    const name = `Port Herdr ${bare((app ?? core).latest)}`;
    // A new tab joins the selected project. Dotfiles isn't one, so it goes to Scratch.
    setShared(PROJECT_SELECTED, GENERAL);
    const args = { folder, argv: [...claude, portPrompt(app, core, lagging)] };
    if (space) run("tab.new", { ...args, space: space.id, name });
    else run("space.new", { ...args, machine: "", tab: name });
  }

  dismiss(shown) {
    const d = { ...(shared(DISMISSED) ?? {}) };
    for (const [key, r] of shown) d[key] = r.latest;
    setShared(DISMISSED, d);
  }

  card(t, shown, lagging) {
    const section = ([key, r]) => {
      const n = r.notes;
      const items = [...(n?.new ?? []), ...(n?.fixed ?? [])];
      return v_flex().gap(5)
        .child(h_flex().gap(6).items_center()
          .child(div().font_semibold().text_color(t.foreground).child(key === "app" ? "Herdr app" : "herdr-core"))
          .child(div().text_color(t.muted).child(`${r.installed} → ${bare(r.latest)}`))
          .when(Boolean(n?.date), (el) => el.child(div().text_color(t.dim).child(n.date))))
        .when(Boolean(n), (el) => el.child(div().text_size(11).text_color(t.dim)
          .child([n.new.length && `${n.new.length} new`, n.fixed.length && `${n.fixed.length} fixed`].filter(Boolean).join(" · ") || "No notes")))
        .children(items.slice(0, HEADLINES).map((h) => h_flex().gap(6).items_start()
          .child(div().text_color(t.dim).child("·")).child(div().flex_1().min_w(0).text_color(t.muted).child(h))))
        .when(items.length > HEADLINES, (el) => el.child(div().pl(12).text_size(11).text_color(t.dim).child(`and ${items.length - HEADLINES} more`)));
    };
    const button = (id, label, primary, onClick) => div().id(id).px(10).py(4).rounded(6).text_size(12).cursor_pointer()
      .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.muted)
      .hover((s) => s.opacity(0.85)).on_click(onClick).child(label);
    const app = shown.find(([k]) => k === "app")?.[1];
    const core = shown.find(([k]) => k === "core")?.[1];
    return v_flex().id("releases-card").w(420).p(12).gap(10).bg(t.popover).text_size(12)
      .rounded(8).border(1).border_color(t.border).shadow_md()
      .children(shown.map(section))
      .when(lagging.length > 0, (el) => el.child(div().h(1).bg(t.border)).child(v_flex().gap(4)
        .child(div().text_size(11).text_color(t.dim).child("Changed upstream since our last sync"))
        .children(lagging.map((f) => h_flex().gap(6)
          .child(div().text_color(t.muted).child(f.ours))
          .child(div().text_color(t.dim).child(f.ours === f.upstream ? `since ${f.version}` : `from ${f.upstream}, since ${f.version}`))))))
      .child(h_flex().gap(8).pt(2).items_center()
        .child(button("releases-port", "Port to our mods", true, () => this.port(app, core, lagging)))
        .child(button("releases-notes", "Changelog", false, () => exec("xdg-open", [`https://github.com/herdrdev/${REPOS[app ? "app" : "core"]}/blob/${(app ?? core).latest}/CHANGELOG.md`]).catch(() => {})))
        .child(div().flex_1())
        .child(button("releases-dismiss", "Dismiss", false, () => this.dismiss(shown))));
  }

  render() {
    const t = theme();
    const data = shared(KEY);
    const dismissed = shared(DISMISSED);
    const shown = off() ? [] : Object.keys(REPOS).map((k) => [k, pending(data, dismissed, k)]).filter(([, r]) => r);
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
    const lagging = shown.some(([k]) => k === "app") ? data.repos.app.behind ?? [] : [];
    const chip = h_flex().id("releases-chip").gap(6).items_center().cursor_pointer().text_color(t.muted)
      .hover((s) => s.text_color(t.foreground))
      .child(div().size(6).rounded_full().bg(t.accent))
      .child(label).child(div().text_color(t.dim).child("↑"));
    // The last item in the bar: quota's 14px inset plus 2 make the bar's 16px gap.
    return h_flex().size_full().pl(2).pr(14).items_center().justify_end().bg(t.chrome).text_size(12)
      .child(HoverCard.new("releases-hover").open_delay(250).close_delay(250).anchor("bottom_right")
        .trigger(chip).content(this.card(t, shown, lagging)));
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
