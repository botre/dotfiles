// Agents grouped by project (Scratch first, as in the sidebar); parents take
// their most urgent sub-agent's place.
// A viewed done agent stays in Done until left. A finished agent can be parked
// or snoozed into folded shelves at the bottom (inbox.js); new work brings it back.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, terminals, panes, focused, spaces, run, theme, shared, setShared, setAgentOrder, openOverlay, closeOverlay, props, window, layout, hc, notify, nextCommand, home, keys, machines, exec } from "herdr";
import { SessionTracker } from "./sessions.js";
import { CiTracker, CI } from "./ci.js";
import { helperName } from "./model.js";
import { OBSERVATIONS } from "./conversations.js";
import { GENERAL, generalProject, PROJECT_LIST, PROJECT_PENDING, PROJECT_FAVICONS, PROJECT_DIRS, GRID, MENU, projectIconView, statusGlyph, statusSlot, gridRow, liveProjects, projectRank, tabProjects, projectIcon, PROJECT_ACTION, formatShortcut, TAB_REVEAL } from "./projects.js";
import { machineChoices, machineOf, moveAgent, forkAgent, sessionOf } from "./move.js";
import { SETTLED, SNOOZED, PENDING, ACTION, parseSettled, parseSnoozed, labelOf, withPending, presets, wakeLabel, reference } from "./inbox.js";

// Claude Code and Codex as clean one-colour marks: the shipped icons are a pixel
// sprite that blurs when scaled and a logo on a white square.
const BRAND = { claude: ["mods/agent-list/icons/claude.svg", "#D97757"], codex: ["mods/agent-list/icons/codex.svg", "#6F7DFF"] };

// A run that stops stays with Working this long, so a quick follow-up doesn't move it twice.
const GRACE = 2000;
const UNDO_MS = 5000;
const UNDO_ICON = "mods/agent-list/undo.svg";
const PARK_ICON = "mods/agent-list/park.svg";

// Opens an agent the person picked. The tab bar then keeps its tab in view even
// when it is parked (agent-tabs, revealStep).
// A failed run on the agent's pull request; a click opens its checks.
function ciMark(t, address) {
  const ci = (shared(CI) ?? {})[address];
  if (ci?.checks !== "fail") return null;
  return div().id(`ci-${address}`).flex_none().text_size(11).text_color(t.blocked).cursor_pointer()
    .tooltip(`Checks failed on #${ci.number}`)
    .on_click((_e, cx) => {
      cx.stop_propagation();
      if (String(ci.url).startsWith("https://github.com/")) exec("xdg-open", [`${ci.url}/checks`]).catch(() => {});
    })
    .child("✗");
}

function openPane(pane) {
  if (!pane) return;
  setShared(TAB_REVEAL, { pane, at: Date.now() });
  run("pane.focus", { pane });
}
const PLAY_ICON = "mods/agent-list/play.svg";
const X_ICON = "mods/workspace-chrome/x.svg";
// Shared by the resume mod: sessions that a restart left waiting in their tab.
const RESUME_WAITING = "resume.waiting";
const RESUME_ACTION = "resume.action";
// The element builders the shared grid helpers draw with (projects.js). Each is
// looked up when called, so a test can leave out the ones it never draws.
const UI = { div: (...a) => div(...a), h_flex: (...a) => h_flex(...a), svg: (...a) => svg(...a), image: (...a) => image(...a) };

// What an agent puts before its title: a status glyph or spinner and the
// separator after it ("✦  Working", "⠋ - Thinking"), and Codex's blinking
// "[ ! ] " / "[ . ] " mark. It stops at an opening bracket or quote, so a title
// that starts with one ("[web] login") keeps it, and at an emoji ("🔴 login",
// "❤️ deploy"), except for known status marks. As Herdr's agents list (0.1.18).
const TITLE_PREFIX_RE = /^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u;
// Codex's blinking "[ ! ] " / "[ . ] " mark before its title.
const CODEX_MARK_RE = /^\[ [!.] \] /;
// Only a status glyph, so a path keeps its leading ~ or /.
const GLYPH_PREFIX_RE = /^[^\p{L}\p{N}~/]+/u;
const PATH_TITLE_RE = /^[~/]|^[A-Za-z]:\\/;

const DIGITS_RE = /^\d+$/;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// To the rail (on macOS wide enough for the traffic lights), or back to the width it had.
function toggleSidebar() {
  const width = find(layout(), "sidebar")?.size?.px;
  if (!narrow()) setShared("sidebar.width", width);
  // Mods edited before the rail went by width still read the flag.
  setShared("sidebar.collapsed", !narrow());
  run("layout.resize", { id: "sidebar", px: narrow() ? (shared("sidebar.width") ?? 268) : window()?.platform === "macos" ? 76 : 44 });
}

export const clean = (s) => (s ?? "").replace(TITLE_PREFIX_RE, "").replace(CODEX_MARK_RE, "").trim();

// Each tab's lead pane, from one pane snapshot: its first agent, else its first
// focused terminal, else its first terminal. Every panes() call copies the whole list.
export function leadPanes(all) {
  const leads = new Map();
  for (const p of all) {
    if (!p.terminal) continue;
    const current = leads.get(p.tab);
    if (!current || (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused)))) leads.set(p.tab, p);
  }
  return leads;
}

// A tab's name, or its lead's live title when that says more: the tab is unnamed
// or only named after the program, and the title is no path, user@host, program
// name or terminal address.
export function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = PATH_TITLE_RE.test((l?.title ?? "").replace(GLYPH_PREFIX_RE, ""));
  const telling = live && live !== (l?.terminal ?? l?.address) && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
  return (tab.name === prog || !tab.named) && telling ? live : tab.name;
}

// Each listed agent's label. Agents sharing a tab each go by their own title,
// since the tab's name would read the same for all of them.
export function agentLabels(list, tabs, leads) {
  const counts = new Map();
  for (const a of list) counts.set(a.tab, (counts.get(a.tab) ?? 0) + 1);
  return new Map(list.map((a) => {
    const tab = tabs.get(a.tab);
    if (!tab) return [a.address, a.title || a.program?.name || ""];
    const many = counts.get(a.tab) > 1;
    return [a.address, title(many ? { ...tab, named: false } : tab, many ? a : leads.get(a.tab))];
  }));
}

// Each terminal list's live children by parent, built once per list: a render
// asks for the sub-agents of every row several times. terminals() hands out a
// new array on each call, so a list never changes under its index.
const KIDS = new WeakMap();
function liveKids(all, addr) {
  let index = KIDS.get(all);
  if (!index) {
    index = new Map();
    for (const k of all) {
      if (k.state !== "live" || k.parent == null) continue;
      if (index.has(k.parent)) index.get(k.parent).push(k);
      else index.set(k.parent, [k]);
    }
    KIDS.set(all, index);
  }
  return index.get(addr) ?? [];
}

// Live sub-agents of `addr`, depth first, each with the tree lines in front of it.
export function subTree(all, addr, lead = []) {
  const kids = liveKids(all, addr);
  return kids.flatMap((k, i) => {
    const last = i === kids.length - 1;
    return [
      { t: k, lines: [...lead, last ? "└" : "├"] },
      ...subTree(all, k.address, [...lead, last ? "" : "│"]),
    ];
  });
}

// Agents that show in a parent's tree: a kept sub-agent (one with its own pane)
// is in agents() too, and shows once, under its parent.
export function nestedAgents(parents, all) {
  return new Set(parents.flatMap((a) => subTree(all, a.address).map((s) => s.t.address)));
}

// A saved value parsed, or `fallback` when it is missing, corrupt or not the
// expected kind (an object or an array), so a bad value can't break the view.
export function saved(raw, fallback) {
  let value;
  try { value = JSON.parse(raw ?? "null"); } catch { return fallback; }
  if (Array.isArray(fallback)) return Array.isArray(value) ? value : fallback;
  return value && typeof value === "object" && !Array.isArray(value) ? value : fallback;
}
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
// Pane-less sub-agents are absent from agents(). Treat errors as blocked.
// Their parent reports completion, so display their done state as idle.
// A kept sub-agent (one with a pane) is in agents(): it keeps its own status, done included.
const kidStatus = (k, listed) => {
  if (listed.has(k.address)) return listed.get(k.address);
  const s = k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};
// The statuses of an agent's live sub-agents, at any depth.
const kidStatuses = (all, addr, listed) => liveKids(all, addr)
  .flatMap((k) => [kidStatus(k, listed), ...kidStatuses(all, k.address, listed)]);
// How many helpers an agent waits on: it has stopped while they still work.
const waitingOn = (a, all, listed) => (a.status === "working" || a.status === "blocked" ? 0
  : kidStatuses(all, a.address, listed).filter((s) => s === "working").length);

// Each agent's project, from its tab: Scratch without a label, or when the
// label names a project that is gone. Returns address -> project id.
export function agentProjects(list, allSpaces, allPanes, terms, projects, pending = null, now = Date.now()) {
  const known = new Set(liveProjects(projects).map((p) => p.id));
  const byTab = tabProjects(allSpaces, allPanes, terms, known, pending, now);
  return new Map(list.map((a) => [a.address, byTab.get(a.tab) ?? GENERAL]));
}

// Agents in project order (Scratch first, then by name), each project's
// agents next to each other in `list`'s order, as header groups.
export function projectGroups(list, projectOf, projects) {
  const rank = projectRank(projects);
  const names = new Map(liveProjects(projects).map((p) => [p.id, p.name]));
  const at = (a) => rank.get(projectOf.get(a.address)) ?? rank.size;
  const groups = [];
  for (const a of [...list].sort((x, y) => at(x) - at(y))) {
    const project = rank.has(projectOf.get(a.address)) ? projectOf.get(a.address) : GENERAL;
    const id = `pj-${project}`;
    if (groups.at(-1)?.id === id) groups.at(-1).members.push(a);
    else groups.push({ id, project, label: project === GENERAL ? generalProject().name : names.get(project) ?? project, status: null, members: [a] });
  }
  return groups;
}

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

function whereIs(address) {
  const pane = panes().find((p) => p.terminal === address);
  const space = pane && spaces().find((s) => s.tabs.some((tab) => tab.id === pane.tab));
  return { pane, space, tab: space?.tabs.find((tab) => tab.id === pane.tab) };
}

// The other spaces on the agent's machine, in sidebar order.
function moveTargets(address) {
  const { space } = whereIs(address);
  if (!space) return [];
  return spaces().filter((s) => s.id !== space.id && (s.machine ?? null) === (space.machine ?? null));
}

// The row menu's entries for an agent, as it stands now (labels as just written).

// The key bound to a global command, labelled as Herdr labels keys.
const keyLabel = (action) => formatShortcut(keys().find((k) => k.section === "global" && k.action === action)?.keys, window()?.platform === "macos");

function menuItems(address, { finished = false, blocked = false } = {}) {
  const term = terminals().find((t) => t.address === address) ?? { address };
  const pending = shared(PENDING);
  const settled = parseSettled(labelOf(term, SETTLED, pending));
  const snoozed = parseSnoozed(labelOf(term, SNOOZED, pending));
  const chrome = (name) => `mods/workspace-chrome/${name}.svg`;
  const items = [];
  items.push({ kind: "rename", icon: chrome("square-pen"), label: "Rename…", hint: keyLabel("tab.rename") });
  items.push({ kind: "reference", icon: chrome("terminal"), label: "Reference" });
  if (sessionOf(term.labels?.resume)) items.push({ kind: "fork", icon: chrome("git-branch"), label: "Fork" });
  // The tab menu's items come first, in its order; the agent's own follow.
  if (whereIs(address).pane) items.push({ kind: "project", icon: chrome("folder"), label: "Move to project…" });
  if (machineChoices(machines(), machineOf(address)).length) items.push({ kind: "machine", icon: chrome("server"), label: "Move to machine…" });
  // Parking keeps its old names inside (kind, label key), so parked agents stay parked.
  if (settled) items.push({ kind: "unsettle", icon: UNDO_ICON, label: "Bring back" });
  else if (finished) items.push({ kind: "settle", icon: PARK_ICON, label: "Park" });
  if (snoozed) items.push({ kind: "wake", icon: UNDO_ICON, label: "Wake now" });
  const targets = moveTargets(address);
  if (targets.length) items.push({ heading: "Move to" });
  for (const s of targets) items.push({ kind: "move", preset: s.id, icon: chrome("layers"), label: s.name });
  // A blocked agent needs you now, so it can't be snoozed.
  if (!blocked && !snoozed) {
    items.push({ heading: "Snooze until" });
    for (const p of presets()) items.push({ kind: "snooze", preset: p.id, icon: chrome("clock"), label: p.label, hint: wakeLabel(p.wake) });
  }
  // Last and set apart, as in the tab menu.
  if (whereIs(address).pane) {
    items.push({ divider: true });
    items.push({ kind: "close", icon: chrome("x"), label: "Close", hint: keyLabel("tab.close") });
  }
  return items;
}

// The machine picker's entries ("" stands for this computer), each with its load
// from the machines footer, so the busy one is plain to see.
const machineItems = (address) => machineChoices(machines(), machineOf(address))
  .map((m) => ({ kind: "machine", preset: m.name ?? "", icon: `mods/workspace-chrome/${m.name ? "server" : "monitor"}.svg`, label: m.label, load: (shared("machines.load") ?? {})[m.name ?? ""] }));

// A machine's CPU and RAM, drawn as the machines footer draws them.
const LOAD_ICONS = [["cpu", "mods/machines/cpu.svg"], ["mem", "mods/machines/memory.svg"]];
function loadHint(t, load) {
  return h_flex().flex_none().gap(8).items_center().text_size(11)
    .children(LOAD_ICONS.filter(([k]) => load[k] !== undefined).map(([k, icon]) => h_flex().gap(4).items_center()
      .child(svg(icon).size(12).flex_none().text_color(t.dim))
      .child(div().w(26).text_right().text_color(load[k] >= 85 ? t.working : t.dim).child(`${load[k]}%`))));
}

// A divider is a 1px line with 4px above and below.
const DIVIDER = 9;
// A popup's height counts its 1px border on each side, as the picker's does.
// At a fractional zoom each row and gap rounds to whole pixels, so a long menu
// needs a little room to spare: 1px for every three items.
const menuHeight = (items) => MENU.pad * 2 + items.reduce((h, it) => h + (it.divider ? DIVIDER : it.heading ? MENU.heading : MENU.row), 0) + MENU.gap * Math.max(0, items.length - 1) + 2
  + Math.ceil(items.length / 3);

// Agent programs a terminal can run while Herdr lists it only once it reports a status.
const AGENT_PROGRAMS = new Set(["claude", "codex"]);
// Claude Code and Codex spin a half circle or braille dots in the title while they work.
const WORKING_TITLE_RE = /^[\u25D0-\u25D3\u2800-\u28FF]/;

// Terminals in a pane that run Claude Code or Codex but report no status, as
// rows like agents()'s. Claude Code stops reporting once it moves a session into
// its background daemon; the title still spins, so it gives a rough status.
// terminals() drops the spinner from titles, so `titles` holds them as hc has them.
export function unreportedAgents(listed, all, allPanes, allSpaces, titles = new Map()) {
  const known = new Set(listed.map((a) => a.address));
  const byTerminal = new Map(allPanes.filter((p) => p.terminal).map((p) => [p.terminal, p]));
  const rows = [];
  for (const t of all) {
    if (t.state !== "live" || known.has(t.address)) continue;
    // By the process's name too: a wrapper (node …/codex) starts with its interpreter.
    const names = [t.foreground?.name, String(t.foreground?.argv?.[0] ?? "").split("/").pop()];
    if (!names.some((n) => AGENT_PROGRAMS.has(n))) continue;
    const pane = byTerminal.get(t.address);
    if (!pane) continue;
    const space = allSpaces.find((s) => s.tabs.some((tab) => tab.id === pane.tab));
    const tab = space?.tabs.find((x) => x.id === pane.tab);
    if (!space || !tab) continue;
    rows.push({
      address: t.address, pane: pane.pane, space: space.id, space_name: space.name,
      tab: tab.id, tab_index: tab.index, tab_name: tab.name,
      status: WORKING_TITLE_RE.test(titles.get(t.address) ?? "") ? "working" : "idle",
      app: null, program: pane.program, title: t.title ?? "", seq: 0, focused: pane.focused, unreported: true,
    });
  }
  return rows;
}

function icon(p, size, color) {
  const brand = BRAND[p?.key];
  if (brand) return svg(brand[0]).size(size).flex_none().text_color(brand[1]);
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

// What an agent's row draws in its icon slot: its project's icon (projectIcon),
// or { program } in Scratch and for a project that is gone. Helpers keep their
// program's icon.
export function rowIcon(a, projectOf, projects, favicons) {
  const id = projectOf?.get(a.address);
  const proj = id && id !== GENERAL ? liveProjects(projects).find((p) => p.id === id) : null;
  return (proj && projectIcon(proj, favicons)) ?? { program: a.program };
}

// A rowIcon drawn at `size`, as the projects sidebar draws it (an emoji is text,
// never a picture).
function drawRowIcon(spec, size, t) {
  if (spec.program) return icon(spec.program, size, t.foreground);
  return projectIconView(UI, t, spec, size);
}

// A program's logo fills its whole box, so it sits 2px smaller in the icon slot
// than a project's picture, and both read the same size.
const programIcon = () => GRID.icon - 2;
const rowIconSize = (spec) => (spec.program ? programIcon() : GRID.icon);

export default class Agents extends View {
  init(_props, cx) {
    if (props()?.rowMenu) return;
    // The Agents overview tab is gone: close any left from before.
    if (props()?.overview) return;
    for (const p of panes().filter((x) => x.mod === "agent-list")) run("pane.close", { pane: p.pane });
    this.folded = new Set(["inbox-snoozed", "inbox-settled"]);
    // Each agent's last state and when it changed (ms), kept across restarts.
    this.changed = saved(localStorage.getItem("changed"), {});
    // Woken from a snooze and not looked at since.
    this.woke = new Set(saved(localStorage.getItem("woke"), []));
    this.sessions = new SessionTracker();
    cx.spawn(async (cx) => this.sessions.sync(cx));
    cx.timer.every(5000, (cx) => cx.spawn(async (cx) => this.sessions.sync(cx)));
    // Pull request checks, for the red mark on a row whose run failed.
    this.ci = new CiTracker();
    const ci = (cx) => { if (window()?.visible !== false) cx.spawn(async (cx) => { if (await this.ci.sync().catch(() => false)) cx.notify(); }); };
    ci(cx);
    cx.timer.every(30000, ci);
    this.rawTitles = new Map();
    cx.timer.every(3000, (cx) => cx.spawn(async (cx) => this.readTitles(cx)));
    // Snoozes are checked on every draw; this draws often enough to wake them on time.
    cx.timer.every(15000, (cx) => cx.notify());
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        try { await this.command(command, cx); } catch (e) { notify({ title: "Agents list", body: String(e), level: "error" }); }
        cx.notify();
      }
    });
  }

  // Reads the titles of agents that report no status as hc has them, spinner and all.
  async readTitles(cx) {
    if (this.readingTitles || window()?.visible === false) return;
    this.readingTitles = true;
    try {
      const next = new Map();
      for (const address of this.unreported ?? []) {
        const r = await hc(["get", address, "--json"]).catch(() => null);
        try { if (r?.code === 0) next.set(address, JSON.parse(r.stdout).title ?? ""); } catch { /* not JSON: no title */ }
      }
      const changed = next.size !== this.rawTitles.size || [...next].some(([a, title]) => this.rawTitles.get(a) !== title);
      this.rawTitles = next;
      if (changed) cx.notify();
    } finally { this.readingTitles = false; }
  }

  // Asks the resume mod to resume or forget the sessions of these terminals,
  // and drops their rows now rather than at its next look.
  resumeAction(kind, addresses, cx) {
    setShared(RESUME_WAITING, (shared(RESUME_WAITING) ?? []).filter((w) => !addresses.includes(w.address)));
    setShared(RESUME_ACTION, { kind, addresses, at: Date.now() });
    run("resume.act");
    this.hovered = null;
    cx.notify();
  }

  // The "Can be resumed" section: tabs a restart turned back into shells
  // that still hold an agent's session. Empty when there are none.
  resumable(t, now, allPanes = panes()) {
    const byTerminal = new Map(allPanes.filter((p) => p.terminal).map((p) => [p.terminal, p]));
    const waiting = (shared(RESUME_WAITING) ?? []).filter((w) => byTerminal.has(w.address));
    if (!waiting.length) return [];
    const all = waiting.map((w) => w.address);
    const link = (id, text, tip, onClick) => div()
      .id(id)
      .px(5)
      .rounded(4)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tip)
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(text);
    const header = h_flex()
      .id("resume-header")
      .px(8)
      .pt(8)
      .h(30)
      .flex_none()
      .gap(2)
      .items_center()
      .text_size(11)
      .font_medium()
      .child(div().truncate().text_color(t.accent).child("Can be resumed"))
      .child(div().pl(4).text_color(t.dim).child(String(waiting.length)))
      .child(div().flex_1())
      .child(link("resume-all", "Resume all", "Resume every session (Ctrl+Shift+R)", (cx) => this.resumeAction("resume", all, cx)))
      .child(link("resume-dismiss-all", "Dismiss all", "Forget these sessions; the tabs stay shells", (cx) => this.resumeAction("forget", all, cx)));
    const button = (id, glyph, tip, onClick) => div()
      .id(id)
      .flex_none()
      .p(2)
      .rounded(4)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tip)
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(svg(glyph).size(13));
    const row = (w) => {
      const pane = byTerminal.get(w.address);
      const key = `resume:${w.address}`;
      const hovered = this.hovered === key;
      // The tab names the work; an automatic tab number says nothing, so the space does.
      const named = Boolean(w.tab) && !DIGITS_RE.test(w.tab);
      const name = named ? w.tab : w.space ?? w.address;
      const more = named ? w.space : null;
      const agent = w.agent === "codex" ? "Codex" : "Claude";
      return gridRow(UI, {
        id: `resume-${w.address}`,
        icon: icon({ key: w.agent, icon: `icons/${w.agent}.svg` }, programIcon(), t.muted).opacity(hovered || pane.focused ? 1 : 0.6),
        name: h_flex().flex_1().min_w(0).gap(5).items_center()
          .child(div().min_w(0).max_w(more ? 120 : 200).truncate().text_color(t.foreground).child(name))
          .when(Boolean(more), (el) => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`\u00b7 ${more}`))),
        details: hovered
          ? [h_flex().gap(1).items_center()
            .child(button(`resume-run-${w.address}`, PLAY_ICON, `Resume ${agent}`, (cx) => this.resumeAction("resume", [w.address], cx)))
            .child(button(`resume-dismiss-${w.address}`, X_ICON, "Dismiss: forget this session, keep the shell", (cx) => this.resumeAction("forget", [w.address], cx)))]
          : [Boolean(w.active) && div().text_size(11).text_color(t.dim).child(duration(now - w.active))],
      })
        .when(pane.focused, (el) => el.bg(t.selected))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_hover((on, cx) => {
          if (on) this.hovered = key;
          else if (this.hovered === key) this.hovered = null;
          cx.notify();
        })
        .on_click(() => openPane(pane.pane));
    };
    return [header, ...waiting.map(row)];
  }

  // Key commands, and what the row menu asks for (it closes before its tasks could finish).
  async command(command, cx) {
    if (command === "clear") return this.clearSettled(this.parked ?? [], cx);
    if (command !== "act") return;
    const act = shared(ACTION);
    if (!act || Date.now() - act.at > 10000) return;
    setShared(ACTION, null);
    const { kind, address } = act;
    if (kind === "settle") return this.putAway([address], "Parked", (a) => ({ [SETTLED]: `${Date.now()}:${this.terms?.get(a)?.turn ?? 0}`, [SNOOZED]: "" }), cx);
    if (kind === "snooze") {
      const wake = presets(Date.now()).find((p) => p.id === act.preset)?.wake;
      if (!wake) { notify({ title: "That time has passed", level: "warning", timeout: 3000 }); return; }
      return this.putAway([address], "Snoozed", () => ({ [SNOOZED]: String(wake), [SETTLED]: "" }), cx);
    }
    if (kind === "unsettle") return this.write(address, { [SETTLED]: "" });
    if (kind === "wake") return this.write(address, { [SNOOZED]: "" });
    if (kind === "reference") return this.reference(address, cx);
    // An agent tab's right-click asks for the same menu as the agent's row.
    if (kind === "menu") return this.openMenu({ address });
    if (kind === "move") return this.move(address, act.preset, cx);
    // A move can take minutes, so other commands don't wait for it.
    if (kind === "fork") return void this.fork(address, cx);
    if (kind === "machine") return void (act.preset == null ? this.pickMachine(address) : this.moveToMachine(address, act.preset || null, cx));
    // Without a name, Herdr asks for one, as the tab's own Rename does.
    if (kind === "rename") { const tab = whereIs(address).pane?.tab; if (tab) run("tab.rename", { id: tab }); }
  }

  // Moves an agent's pane to a new tab in another space; it keeps running.
  // Herdr has no move, so its pane goes (terminal.park, which also turns off
  // keep) and comes back as a tab of the selected space (terminal.keep, which
  // turns keep back on). The space in view stays the same.
  async move(address, spaceId, cx) {
    const from = whereIs(address);
    const to = spaces().find((s) => s.id === spaceId);
    if (!from.pane || !to) return;
    const back = spaces().find((s) => s.active)?.id;
    // A tab's name goes with it only when the agent was all of it; otherwise
    // "" gives the new tab Herdr's automatic name (keep names it by address).
    const name = from.tab?.named && from.tab.panes === 1 ? from.tab.name : "";
    const until = async (done) => {
      for (let i = 0; i < 40; i++) { if (done()) return true; await cx.sleep(75); }
      return false;
    };
    const fail = (why) => notify({ title: `Couldn't move it to ${to.name}`, body: why, level: "error" });
    run("terminal.park", { terminal: address });
    if (!(await until(() => !panes().some((p) => p.terminal === address)))) return fail("Its pane didn't go away.");
    run("space.select", { id: spaceId });
    run("terminal.keep", { terminal: address, place: "tab" });
    const landed = await until(() => whereIs(address).space?.id === spaceId);
    if (landed) run("tab.rename", { id: whereIs(address).pane.tab, name });
    if (back) run("space.select", { id: back });
    if (!landed) return fail(`It still runs, without a pane: hc attach ${address}`);
    notify({ title: `Moved to ${to.name}`, level: "success", timeout: 3000 });
  }

  // The row menu again, listing the machines to move the agent to.
  pickMachine(address) {
    const items = machineItems(address);
    if (items.length) openOverlay({ mod: "agent-list", kind: "popup", width: 250, height: menuHeight(items), props: { rowMenu: address, machines: true } });
  }

  // Carries the agent to another machine (move.js); one move at a time.
  async moveToMachine(address, to, cx) {
    if (this.moving) { notify({ title: "A move is already running", level: "warning", timeout: 3000 }); return; }
    this.moving = true;
    try {
      await moveAgent({ exec, hc, notify, run, agents, terminals, panes, spaces, dirs: shared(PROJECT_DIRS) ?? {}, sleep: (ms) => cx.sleep(ms) }, address, to);
    } catch (e) { notify({ title: "Couldn't move the agent", body: String(e), level: "error" }); }
    finally { this.moving = false; }
  }

  // A copy of the conversation in a new tab beside it, brought into view once it opens.
  async fork(address, cx) {
    // The tab's name, which tab-titles keeps to the agent's title.
    const name = whereIs(address).tab?.name ?? "";
    const fresh = await forkAgent({ hc, notify, run, panes, spaces, terminals }, address, name);
    for (let i = 0; fresh && i < 20; i++) {
      const pane = panes().find((p) => p.terminal === fresh || p.terminal === fresh.split("/").pop());
      if (pane) return openPane(pane.pane);
      await cx.sleep(250);
    }
  }

  // Writes labels on an agent's terminal, shown at once as pending.
  async write(address, fields) {
    setShared(PENDING, withPending(shared(PENDING), address, fields));
    const r = await hc(["label", address, ...Object.entries(fields).map(([k, v]) => `${k}=${v}`)]).catch((e) => ({ code: 1, stderr: String(e) }));
    if (r.code === 0) return true;
    const pending = { ...(shared(PENDING) ?? {}) };
    delete pending[address];
    setShared(PENDING, pending);
    notify({ title: "Couldn't update the agent", body: r.stderr?.trim() || undefined, level: "error" });
    return false;
  }

  label(address, key) {
    return labelOf(this.terms?.get(address) ?? { address }, key, shared(PENDING));
  }

  // Parks or snoozes agents: the one in view hands focus
  // to the next card, and an Undo notice offers them back.
  async putAway(addresses, verb, fields, cx) {
    const items = addresses.map((address) => ({
      address,
      [SETTLED]: this.label(address, SETTLED),
      [SNOOZED]: this.label(address, SNOOZED),
    }));
    this.moveOn(addresses);
    const now = Date.now();
    const more = this.undo?.verb === verb && now < this.undo.until ? this.undo.items : [];
    this.undo = { verb, items: [...more, ...items], until: now + UNDO_MS };
    cx.timer.after(UNDO_MS + 50, (cx) => cx.notify());
    // The row moves away from under the pointer, and no hover-out comes.
    this.hovered = null;
    cx.notify();
    for (const address of addresses) await this.write(address, fields(address));
  }

  async undoLast(cx) {
    const undo = this.undo;
    if (!undo) return;
    this.undo = null;
    cx.notify();
    for (const it of undo.items) await this.write(it.address, { [SETTLED]: it[SETTLED], [SNOOZED]: it[SNOOZED] });
  }

  // Works out the shelves from the labels, and brings agents back: a parked one
  // when it or a sub-agent works or waits for you, or a turn has ended since
  // (also while no window was open); a snoozed one when it is due (with a
  // notification) or blocked (without).
  inbox(list, all, rankOf, now, cx) {
    this.shelf = new Map();
    this.finished = new Set();
    this.inflight ??= new Set();
    const effects = [];
    const bringBack = (address, key, after) => {
      const id = `${address}:${key}`;
      if (this.inflight.has(id)) return;
      this.inflight.add(id);
      effects.push(async () => {
        try { if (await this.write(address, { [key]: "" })) after?.(); } finally { this.inflight.delete(id); }
      });
    };
    for (const a of list) {
      const term = this.terms.get(a.address);
      const statuses = [a.status, ...kidStatuses(all, a.address, this.listed)];
      const blocked = statuses.includes("blocked") || statuses.includes("error");
      const busy = blocked || statuses.includes("working");
      if (!busy && rankOf(a) !== RANK.working) this.finished.add(a.address);
      if (a.focused && this.woke.delete(a.address)) localStorage.setItem("woke", JSON.stringify([...this.woke]));
      const settled = parseSettled(this.label(a.address, SETTLED));
      if (settled) {
        if (busy || (term?.turn ?? 0) > settled.turn) bringBack(a.address, SETTLED);
        else this.shelf.set(a.address, { kind: "settled", at: settled.at });
        continue;
      }
      const wake = parseSnoozed(this.label(a.address, SNOOZED));
      if (wake === null) continue;
      if (blocked) bringBack(a.address, SNOOZED);
      else if (now >= wake) bringBack(a.address, SNOOZED, () => {
        this.woke.add(a.address);
        localStorage.setItem("woke", JSON.stringify([...this.woke]));
        notify({ title: "Snooze over", body: [a.space_name, a.tab_name].filter(Boolean).join(" · ") || a.address, level: "info", action: { name: "agent.focus", args: { terminal: a.address } } });
      });
      else this.shelf.set(a.address, { kind: "snoozed", wake });
    }
    // Written from a timer, never while drawing.
    if (effects.length) cx.timer.after(0, (cx) => cx.spawn(async (cx) => { for (const f of effects) await f(); cx.notify(); }));
  }

  // After putting away the agent in view, shows the card below it (from the last, the first).
  moveOn(addresses) {
    const order = this.activeOrder ?? [];
    const i = order.findIndex((a) => a.focused);
    if (i < 0 || !addresses.includes(order[i].address)) return;
    const next = [...order.slice(i + 1), ...order.slice(0, i)].find((a) => !addresses.includes(a.address));
    if (next) run("pane.focus", { pane: next.pane });
  }

  // Types a one-line pointer to an agent into the agent in view, without Enter.
  // It goes through the clipboard, which gets its old text back afterwards.
  reference(address, cx) {
    const target = focused()?.terminal;
    if (!target || target === address) {
      notify({ title: "Show another agent first", body: "The reference is typed into the agent in view.", level: "info", timeout: 3000 });
      return;
    }
    const a = agents().find((x) => x.address === address);
    const allPanes = panes();
    const pane = allPanes.find((p) => p.terminal === address);
    // A tab's shell has no agent entry; its pane still names the tab.
    const tab = spaces().flatMap((s) => s.tabs).find((t) => t.id === (a?.tab ?? pane?.tab));
    const text = reference({ address, title: tab ? title(tab, leadPanes(allPanes).get(tab.id)) : a?.title, cwd: pane?.cwd, home: home() });
    const old = cx.read_from_clipboard();
    cx.write_to_clipboard(text);
    run("terminal.paste");
    // Only text comes back; a slow paste could still read the old text.
    if (old !== undefined) cx.timer.after(500, (cx) => cx.write_to_clipboard(old));
  }

  // Asks before it closes the panes of parked agents; the confirm dialog runs
  // agent-list.clear, which closes the ones parked by then.
  askClear(members) {
    const n = members.length;
    openOverlay({
      mod: "confirm",
      kind: "dialog",
      width: 380,
      height: 150,
      props: {
        title: "Close parked agents?",
        detail: `This closes the panes of ${n} parked agent${n === 1 ? "" : "s"}.`,
        command: { name: "agent-list.clear" },
      },
    });
  }

  // Closes the panes of parked agents. Not the one in view or its tab, and
  // never a space's last pane (pane.close refuses it).
  clearSettled(members, cx) {
    const tab = focused()?.tab;
    const spaceOf = new Map(spaces().flatMap((s) => s.tabs.map((t) => [t.id, s.id])));
    const left = new Map();
    for (const p of panes()) left.set(spaceOf.get(p.tab), (left.get(spaceOf.get(p.tab)) ?? 0) + 1);
    let closed = 0, kept = 0;
    for (const a of members) {
      if (a.focused || a.tab === tab) { kept++; continue; }
      const space = spaceOf.get(a.tab);
      if ((left.get(space) ?? 0) <= 1) { kept++; continue; }
      run("pane.close", { pane: a.pane });
      left.set(space, left.get(space) - 1);
      closed++;
    }
    notify({
      title: closed ? `Closed ${closed} parked agent${closed === 1 ? "" : "s"}` : "Nothing to close",
      body: kept ? `Kept ${kept}: in view, or the last pane in its space.` : undefined,
      level: closed ? "success" : "info",
      timeout: 4000,
    });
  }

  // Opens the row menu on right-click.
  openMenu(a) {
    const finished = this.finished?.has(a.address) ?? false;
    const blocked = (this.urgency?.get(a.address) ?? 0) === RANK.blocked;
    const opts = { finished, blocked };
    openOverlay({ mod: "agent-list", kind: "popup", width: 250, height: menuHeight(menuItems(a.address, opts)), props: { rowMenu: a.address, ...opts } });
  }

  rowMenu(t) {
    const p = props();
    const act = (it) => {
      // Close ends the agent: its tab when it's alone there, else just its pane.
      if (it.kind === "close") {
        const { pane } = whereIs(p.rowMenu);
        closeOverlay(p.overlay);
        if (!pane) return;
        const alone = panes().filter((x) => x.tab === pane.tab).length === 1;
        if (alone) run("tab.close", { id: pane.tab });
        else run("pane.close", { pane: pane.pane });
        return;
      }
      // The picker is a popup of its own; the projects sidebar does the move.
      if (it.kind === "project") {
        const tab = whereIs(p.rowMenu).pane?.tab;
        closeOverlay(p.overlay);
        if (tab) {
          setShared(PROJECT_ACTION, { kind: "pick", tab, at: Date.now() });
          run("projects.act");
        }
        return;
      }
      setShared(ACTION, { kind: it.kind, address: p.rowMenu, preset: it.preset, at: Date.now() });
      run("agent-list.act");
      closeOverlay(p.overlay);
    };
    // Centred, so the room to spare splits between top and bottom.
    return v_flex()
      .size_full()
      .justify_center()
      .p(MENU.pad)
      .gap(MENU.gap)
      .bg(t.popover)
      .text_size(12.8)
      .children((p.machines ? machineItems(p.rowMenu) : menuItems(p.rowMenu, p)).map((it, i) => it.divider
        ? div().mx(7).my(4).h(1).flex_none().bg(t.border)
        : it.heading
        ? div().px(8).pt(8).h(MENU.heading).flex_none().text_size(11).text_color(t.dim).child(it.heading)
        : h_flex()
          .id(`menu-${i}`)
          .h(MENU.row)
          .px(8)
          .gap(9)
          .flex_none()
          .rounded(MENU.radius)
          .items_center()
          .text_color(t.foreground)
          .hover((el) => el.bg(t.hover))
          .on_click(() => act(it))
          .child(svg(it.icon).size(14).flex_none().text_color(t.muted))
          .child(div().flex_1().truncate().child(it.label))
          .when(Boolean(it.hint), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(it.hint)))
          .when(Boolean(it.load), (el) => el.child(loadHint(t, it.load)))));
  }

  // Viewing a done agent makes it idle; that must not reset its status timer.
  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      const was = this.changed[a.address];
      if (was?.s === s) continue;
      // The core's status time is only as of the app's start, so it seeds an
      // agent seen for the first time and is never read again.
      const core = this.terms?.get(a.address)?.status_ms;
      const at = was || !Number.isFinite(core) || core > now ? now : core;
      this.changed[a.address] = { s, at, prev: was?.s ?? null };
      dirty = true;
    }
    if (!dirty) return;
    // The agent list can be empty during startup, so retain recent timestamps.
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("changed", JSON.stringify(this.changed));
  }

  // Keep completed agents in Done until focus leaves, so rows do not move mid-click.
  hold(list) {
    const cur = list.find((a) => a.focused);
    const same = cur && cur.address === this.held?.address;
    // Arriving, or any change but done turning idle, sets what it was.
    if (!same || cur.status !== "idle") this.held = cur ? { address: cur.address, rank: RANK[cur.status] ?? 0 } : null;
  }

  rank(a, now = Date.now()) {
    const sawDone = a.address === this.held?.address && this.held.rank === RANK.done && a.status === "idle";
    const r = sawDone ? RANK.done : RANK[a.status] ?? 0;
    // Blocked leaves Working at once; anything else waits out the grace.
    const c = this.changed?.[a.address];
    if (r !== RANK.blocked && r !== RANK.working && c?.prev === "working" && now - c.at < GRACE) {
      this.graced = true;
      return RANK.working;
    }
    return r;
  }

  peek(addr) {
    run("terminal.peek", { terminal: addr });
  }

  tree(all, addr) {
    return subTree(all, addr);
  }

  subRow(t, s, shown) {
    const k = s.t;
    const st = kidStatus(k, this.listed);
    const pic = icon(k.program, 14, t.foreground);
    const on = k.address === shown;
    return h_flex()
      .id(`sub-${k.address}`)
      // The tree line hangs from the middle of the parent's icon.
      .pl(GRID.rowPx + GRID.icon / 2 - 1)
      .pr(GRID.rowPx)
      .rounded(GRID.radius)
      .h(26)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12)
      .when(on, (el) => el.bg(t.raised))
      .hover((s) => s.bg(t.hover))
      // A kept sub-agent has a pane to go to; one without only peeks.
      .on_click(() => (this.listed.has(k.address) ? openPane(panes().find((p) => p.terminal === k.address)?.pane) : this.peek(k.address)))
      .children(s.lines.map(l => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(l), el => el.border_l(1.5).border_color(t.input))
        .when(l === "└" || l === "├", el => el.border_b(1.5).rounded_bl(6))))
      .when(Boolean(pic), el => el.child(div().mr(8).child(pic)))
      .child(div().flex_1().truncate().text_color(on ? t.foreground : t.muted).child(helperName(k, shared(OBSERVATIONS)?.[k.address])))
      .child(this.status(t, { status: st }));
  }

  // Every status fits the grid's status slot, so a change never moves the name.
  status(t, a) {
    return statusSlot(UI, this.glyph(t, a))
      .when(Boolean(a.unreported), (el) => el.id(`unreported-${a.address}`).opacity(0.5)
        .tooltip("Not reporting to Herdr; status read from its title"));
  }

  glyph(t, a) {
    // A slower spinner: the agent itself waits on helpers that still work.
    if (a.waiting) return div().id(`waiting-${a.address}`).tooltip(`Waiting on ${a.waiting} helper${a.waiting === 1 ? "" : "s"}`).child(statusGlyph(UI, t, a.status, true));
    return statusGlyph(UI, t, a.status);
  }

  render(cx) {
    const t = theme();
    if (props()?.overview) return div();
    if (props()?.rowMenu) return this.rowMenu(t);
    const collapsed = narrow();
    const all = terminals();
    let list = agents();
    // One read of panes and spaces per render: every host read copies the whole list.
    const allPanes = panes(), allSpaces = spaces();
    const unreported = unreportedAgents(list, all, allPanes, allSpaces, this.rawTitles);
    this.unreported = unreported.map((a) => a.address);
    list = [...list, ...unreported];
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    this.terms = new Map(all.map((k) => [k.address, k]));
    const inView = focused()?.agent;
    const now = Date.now();
    this.track(list, now);
    this.hold(list);
    this.graced = false;
    // A helper's done is its own row's news: it doesn't pull a working parent out of Working.
    const kidRank = (s) => RANK[s === "done" ? "idle" : s] ?? 0;
    const urgency = new Map(list.map((a) => [a.address, Math.max(this.rank(a, now), ...kidStatuses(all, a.address, this.listed).map(kidRank))]));
    this.urgency = urgency;
    const rankOf = (a) => urgency.get(a.address);
    if (this.graced && !this.graceTimer) {
      this.graceTimer = true;
      cx.timer.after(GRACE + 50, (cx) => { this.graceTimer = false; cx.notify(); });
    }
    this.inbox(list, all, rankOf, now, cx);
    // A kept sub-agent shows under its parent's tree, not in a row of its own:
    // only where that tree shows, so not on the rail or under a shelved parent.
    const nested = collapsed ? new Set() : nestedAgents(list.filter((a) => !this.shelf.has(a.address)), all);
    list = list.filter((a) => !nested.has(a.address));
    // Use tab numbers only when space and title would otherwise be ambiguous.
    // Labels are worked out once, since the sort asks for them on every comparison.
    const labels = agentLabels(list, new Map(allSpaces.flatMap((s) => s.tabs).map((tab) => [tab.id, tab])), leadPanes(allPanes));
    const label = (a) => labels.get(a.address) ?? "";
    const spaceAt = new Map(allSpaces.map((s, i) => [s.id, i]));
    const byName = (x, y) => `${x.space_name ?? ""} ${label(x)}`.localeCompare(`${y.space_name ?? ""} ${label(y)}`, undefined, { numeric: true, sensitivity: "base" });
    list = [...list].sort((x, y) => (spaceAt.get(x.space) ?? 0) - (spaceAt.get(y.space) ?? 0) || byName(x, y));
    const projects = shared(PROJECT_LIST) ?? [];
    const projectOf = agentProjects(list, allSpaces, allPanes, this.terms, projects, shared(PROJECT_PENDING), now);
    const favicons = shared(PROJECT_FAVICONS) ?? {};
    const rowPic = (a) => {
      const spec = rowIcon(a, projectOf, projects, favicons);
      return drawRowIcon(spec, rowIconSize(spec), t);
    };
    const shelved = (kind) => list.filter((a) => this.shelf.get(a.address)?.kind === kind);
    const snoozed = shelved("snoozed").sort((x, y) => this.shelf.get(x.address).wake - this.shelf.get(y.address).wake);
    const settled = shelved("settled").sort((x, y) => this.shelf.get(y.address).at - this.shelf.get(x.address).at);
    list = list.filter((a) => !this.shelf.has(a.address));
    // One group per project (Scratch first), then the shelves.
    const groups = projectGroups(list, projectOf, projects);
    list = groups.flatMap((g) => g.members);
    this.activeOrder = list;
    this.parked = settled;
    // Handed to Herdr only when it changes, not on every draw.
    const order = [...list, ...snoozed, ...settled].map((a) => a.address);
    const orderKey = order.join("\n");
    if (orderKey !== this.orderKey) {
      this.orderKey = orderKey;
      setAgentOrder(order);
    }

    const withKids = (a, i) => {
      const subs = collapsed ? [] : this.tree(all, a.address);
      const r = row(a, i, subs);
      if (this.folded.has(a.address)) return [r];
      return [r, ...subs.map((s) => this.subRow(t, s, inView))];
    };

    // With helpers, a chevron that folds them, just left of the status slot (where
    // a project row has its count), so icons line up with the projects list.
    // The status slot already shows helpers at work, so the chevron stays grey;
    // folded, it turns red only when a hidden helper needs you.
    const caret = (a, subs) => {
      if (!subs.length) return null;
      const slot = div().id(`fold-${a.address}`).w(14).h(18).flex_none().flex().items_center().justify_center();
      const open = !this.folded.has(a.address);
      const blocked = !open && subs.some((s) => kidStatus(s.t, this.listed) === "blocked");
      return slot.rounded(4).cursor_pointer()
        .text_color(blocked ? t.blocked : t.dim)
        .hover((s) => s.text_color(t.foreground))
        .tooltip(open ? "Hide helpers" : `Show ${subs.length} helper${subs.length === 1 ? "" : "s"}`)
        .on_click((_e, cx) => {
          cx.stop_propagation();
          open ? this.folded.add(a.address) : this.folded.delete(a.address);
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(10));
    };

    const detail = new Map(list.map(a => [a.address, DIGITS_RE.test(label(a)) ? null : label(a)]));
    const seen = {};
    for (const a of list) { const k = `${a.space_name}\u0000${detail.get(a.address) ?? ""}`; seen[k] = (seen[k] ?? 0) + 1; }
    for (const a of list) {
      if (detail.get(a.address) == null && seen[`${a.space_name}\u0000`] > 1) detail.set(a.address, label(a));
    }

    const row = (a, i, subs = []) => {
      const more = detail.get(a.address);
      // An agent on another machine (`vps/t7`) says which.
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      const waits = waitingOn(a, all, this.listed);
      const shown = waits ? { ...a, waiting: waits } : a;
      if (collapsed) {
        // A cell as wide as the projects rail's, centred, its number and glyph
        // centred in it; the rail marks the agent you're on.
        return h_flex().justify_center().flex_none().child(h_flex()
          .id(`ag-${a.address}`)
          .w(32)
          .h(26)
          .rounded(6)
          .items_center()
          .justify_center()
          .gap(4)
          .when(a.focused, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click(() => openPane(a.pane))
          .child(div().whitespace_nowrap().text_color(a.focused ? t.foreground : t.muted).child(String(i + 1)))
          .child(this.status(t, shown)));
      }
      const idle = a.status === "idle" && !a.focused && !waits;
      // Woken from a snooze and not looked at since: the name turns accent.
      const woke = this.woke.has(a.address);
      // An automatic tab number says nothing, so such a row goes by its program.
      const name = more ?? (DIGITS_RE.test(label(a)) ? a.program?.name || label(a) : label(a));
      // On the sidebar grid, as the projects list draws its rows.
      return gridRow(UI, {
        id: `ag-${a.address}`,
        icon: rowPic(a),
        name: div().min_w(0).max_w(200).truncate().text_color(woke ? t.accent : idle ? t.muted : t.foreground).child(name),
        details: [machine && div().text_size(11).text_color(t.dim).child(machine), ciMark(t, a.address), caret(a, subs)],
        slot: this.status(t, { ...shown, unreported: a.unreported }),
      })
        .when(a.focused, (el) => el.bg(t.selected))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click(() => openPane(a.pane))
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openMenu(a); });
    };

    if (snoozed.length) groups.push({ id: "inbox-snoozed", label: "Snoozed", status: null, members: snoozed, shelf: true });
    if (settled.length) groups.push({ id: "inbox-settled", label: "Parked", status: null, members: settled, shelf: true });

    // A slim row on a shelf: muted, with how long ago it was parked or when it
    // wakes; hovered, a button that brings it back.
    const shelfRow = (a) => {
      const info = this.shelf.get(a.address);
      const hovered = this.hovered === a.address;
      const pic = rowPic(a);
      const name = label(a);
      const key = info.kind === "settled" ? SETTLED : SNOOZED;
      const back = div()
        .id(`back-${a.address}`)
        .flex_none()
        .p(2)
        .rounded(4)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(info.kind === "settled" ? "Bring back" : "Wake now")
        .on_click((_e, cx) => {
          cx.stop_propagation();
          this.hovered = null;
          cx.spawn(async (cx) => { await this.write(a.address, { [key]: "" }); cx.notify(); });
          cx.notify();
        })
        .child(svg(UNDO_ICON).size(13));
      return gridRow(UI, {
        id: `shelf-${a.address}`,
        icon: pic && div().opacity(a.focused || hovered ? 1 : 0.5).child(pic),
        name: h_flex().flex_1().min_w(0).gap(5).items_center()
          .child(div().min_w(0).max_w(120).truncate().text_color(t.muted).child(a.space_name || name))
          .when(Boolean(a.space_name) && !DIGITS_RE.test(name), (el) => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`· ${name}`))),
        // In the status column, right-aligned as the shelf's count above it.
        slot: h_flex().min_w(GRID.status).h(GRID.status).flex_none().items_center().justify_end()
          .pr((GRID.status - GRID.spinner) / 2)
          .child(hovered ? back : div().text_size(11).text_color(t.dim)
            .child(info.kind === "settled" ? duration(now - info.at) : wakeLabel(info.wake, now))),
      })
        .when(a.focused, (el) => el.bg(t.selected))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_hover((on, cx) => {
          if (on) this.hovered = a.address;
          else if (this.hovered === a.address) this.hovered = null;
          cx.notify();
        })
        .on_click(() => openPane(a.pane))
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openMenu(a); });
    };

    const header = (g) => {
      const open = !this.folded.has(g.id);
      return h_flex()
        .id(g.id)
        .px(GRID.rowPx)
        .pt(8)
        .h(GRID.rowH)
        .flex_none()
        .gap(6)
        .items_center()
        .text_size(11)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => {
          open ? this.folded.add(g.id) : this.folded.delete(g.id);
          cx.notify();
        })
        .on_hover((on, cx) => {
          if (on) this.hovered = `hdr-${g.id}`;
          else if (this.hovered === `hdr-${g.id}`) this.hovered = null;
          cx.notify();
        })
        .child(div().truncate().text_color(t[g.status] ?? t.dim).child(g.label))
        // Folded: a chevron after the name.
        .when(!open, (el) => el.child(svg("mods/workspace-chrome/chevron-right.svg").size(11).flex_none().text_color(t.dim)))
        .child(div().flex_1())
        // Clear shows only under the pointer, so the header stays quiet; it still asks first.
        .when(g.id === "inbox-settled" && this.hovered === `hdr-${g.id}`, (el) => el.child(div()
          .id("inbox-clear")
          .px(5)
          .rounded(4)
          .text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Close the panes of parked agents")
          .on_click((_e, cx) => { cx.stop_propagation(); this.askClear(g.members); })
          .child("Clear")))
        // Project groups show no count or status (the projects list has them). A
        // shelf keeps its count in the status column, right-aligned with the rows' glyphs.
        .when(Boolean(g.shelf), (el) => el.child(h_flex().w(GRID.status).flex_none().justify_end()
          .pr((GRID.status - GRID.spinner) / 2).text_color(t.dim).child(String(g.members.length))));
    };
    const groupRows = (g) => {
      // A folded shelf still shows the agent in view.
      const members = this.folded.has(g.id) ? g.members.filter((a) => g.shelf && a.focused) : g.members;
      return [header(g), ...(g.shelf ? members.map(shelfRow) : members.flatMap(withKids))];
    };
    const rows = collapsed ? list.flatMap(withKids) : groups.filter((g) => !g.shelf).flatMap(groupRows);
    // Snoozed and Parked sit at the bottom of the panel, below the scrolling list.
    const shelves = collapsed ? [] : groups.filter((g) => g.shelf).flatMap(groupRows);
    const undo = this.undo && now < this.undo.until ? this.undo : null;
    const resumable = collapsed ? [] : this.resumable(t, now, allPanes);

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(13)
      .when(!collapsed, (el) =>
        el.child(
          // As the projects list's title row: the title where row content starts,
          // the button centred over the status column, and 10 more above it.
          h_flex()
            .pl(GRID.listPx + GRID.rowPx)
            .pr(GRID.listPx + GRID.rowPx + GRID.status / 2 - 13)
            .pt(10)
            .h(GRID.sectionH + 10)
            .flex_none()
            .items_center()
            .justify_between()
            .child(div().text_size(11).font_medium().text_color(t.dim).child("Agents")),
        ),
      )
      .when(list.length === 0 && !collapsed && !resumable.length, (el) =>
        el.child(div().px(GRID.listPx + GRID.rowPx).text_size(12).text_color(t.dim).child("No agent status yet. Agents show up here when they report their status. Older versions and agents inside tmux may not.")),
      )
      // The list fills the panel, so the shelves below it sit at the bottom; the
      // scrollbar wrapper sizes to its content, so a filling box holds it.
      .child(v_flex().flex_1().min_h(0).child(v_flex().id("ag-list").size_full().min_h(0).px(collapsed ? 0 : GRID.listPx).pb(collapsed ? 0 : GRID.listEnd).gap(GRID.rowGap)
        .overflow_y_scrollbar().mode("always").children([...resumable, ...rows])))
      // Its own height: a scrollbar box would take its whole max height.
      .when(shelves.length > 0, (el) => el.child(v_flex().id("ag-shelves").flex_none().px(GRID.listPx).pb(GRID.listEnd)
        .gap(GRID.rowGap).children(shelves)))
      .when(Boolean(undo) && !collapsed, (el) => el.child(h_flex()
        .mx(GRID.listPx)
        .mb(6)
        .px(GRID.rowPx)
        .h(30)
        .flex_none()
        .rounded(8)
        .bg(t.raised)
        .items_center()
        .gap(8)
        .text_size(12)
        .child(div().flex_1().truncate().text_color(t.muted).child(`${undo.verb} ${undo.items.length} agent${undo.items.length === 1 ? "" : "s"}`))
        .child(div()
          .id("inbox-undo")
          .px(6)
          .rounded(6)
          .text_color(t.foreground)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => cx.spawn(async (cx) => this.undoLast(cx)))
          .child("Undo"))))
      .when(collapsed, (el) =>
        el.child(
          h_flex()
            .h(28)
            .items_center()
            .justify_center()
            .child(
              div()
                .id("collapse")
                .text_size(13)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(toggleSidebar)
                .child("»"),
            ),
        ),
      );
  }
}
