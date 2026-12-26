import { View, div, svg, image, PathBuilder, Background } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, terminals, focused, run, openOverlay, closeOverlay, props, theme, window, shared, setShared, layout, settings, nextCommand } from "herdr";
import { GENERAL, ALL, PROJECT_SELECTED, PROJECT_LIST, PROJECT_PENDING, PROJECT_START_SHOWN, MAIN_STACK, MAIN_START, GRID, liveProjects, tabProjects, projectTabs, projectLabelOf, mainChild, shownTabs, revealStep, INBOX_PENDING, TAB_REVEAL, TAB_REVEALED } from "./projects.js";

// Claude Code and Codex as clean one-colour marks: the shipped icons are a pixel
// sprite that blurs when scaled and a logo on a white square.
const BRAND = { claude: ["mods/agent-list/icons/claude.svg", "#D97757"], codex: ["mods/agent-list/icons/codex.svg", "#6F7DFF"] };

const SELECT_RE = /^select-([1-9])$/;
// The tab row as Herdr 0.1.19's sheet-tabs draws it: tabs 35px high at the bottom of the
// row, the active one on the sheet below it, in its colour.
const TAB_HEIGHT = 35;

// Black or white text, whichever reads better on a program's background (sheet-tabs).
export function inkOn(hex) {
  const lin = (v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16)));
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? "#000000" : "#ffffff";
}

export function mix(background, foreground, weight) {
  return "#" + [1, 3, 5].map((i) => {
    const base = parseInt(background.slice(i, i + 2), 16);
    const ink = parseInt(foreground.slice(i, i + 2), 16);
    return Math.round(base + (ink - base) * weight).toString(16).padStart(2, "0");
  }).join("");
}

// The colour the active tab takes: a program that paints its own background (a zoomed
// pane, or the tab's only one) fills the sheet under the tab, so the tab takes it too and
// still reads as part of the sheet. null: the theme's background.
export function sheetColor(allPanes, tab) {
  const onSheet = (allPanes ?? []).filter((p) => p.tab === tab);
  return (onSheet.find((p) => p.zoomed) ?? (onSheet.length === 1 ? onSheet[0] : null))?.program_background ?? null;
}
// How long a new tab without a project label counts as the selected project's.
const NEWCOMER_MS = 1500;

// The selected project's tabs, from every space on every machine, each with
// its space; `active` marks the tab in focus (each space has its own active tab).
// A label naming a project that is gone counts as Scratch. All shows every tab.
export function projectBarTabs(allSpaces, allPanes, terms, projects, selected, focusedTab, pending = null, now = Date.now()) {
  const known = new Set(liveProjects(projects).map((p) => p.id));
  const project = selected === GENERAL || selected === ALL || known.has(selected) ? selected : GENERAL;
  return projectTabs(allSpaces, project, tabProjects(allSpaces, allPanes, terms, known, pending, now), focusedTab);
}

// The tab in focus: focused().tab, else the shown space's active tab.
function focusedTab(allSpaces) {
  return focused()?.tab ?? allSpaces.find((s) => s.active)?.tabs.find((t) => t.active)?.id ?? null;
}

// One read of the host's lists: every call copies the whole list.
function snapshot() {
  return { allSpaces: spaces(), allPanes: panes(), terms: new Map(terminals().map((k) => [k.address, k])) };
}

// The selected project's tabs now, hidden ones included.
function selectedTabs({ allSpaces, allPanes, terms } = snapshot()) {
  return projectBarTabs(allSpaces, allPanes, terms, shared(PROJECT_LIST) ?? [], shared(PROJECT_SELECTED) ?? GENERAL, focusedTab(allSpaces), shared(PROJECT_PENDING));
}

// What the bar shows now: the selected project's visible tabs, and under All
// one of each mod tab (each space may have its own).
function barTabs(snap = snapshot(), tabs = selectedTabs(snap), keep = shared(TAB_REVEALED)) {
  const shown = visibleTabs(tabs, snap.allPanes, snap.terms, shared(INBOX_PENDING), Date.now(), keep);
  return shared(PROJECT_SELECTED) === ALL ? oneModTab(shown, snap.allPanes) : shown;
}

// One tab per kind of mod tab (only mod panes, no terminal): the one in view,
// else the first. Other tabs all stay.
export function oneModTab(tabs, allPanes) {
  const kind = new Map();
  for (const p of allPanes ?? []) {
    const k = kind.get(p.tab) ?? [];
    k.push(p.terminal || !p.mod ? null : p.mod);
    kind.set(p.tab, k);
  }
  const keyOf = (tab) => {
    const mods = kind.get(tab.id) ?? [];
    return mods.length && mods.every(Boolean) ? [...mods].sort().join(" ") : null;
  };
  const keep = new Map();
  for (const tab of tabs ?? []) {
    const key = keyOf(tab);
    if (key && (!keep.has(key) || tab.active)) keep.set(key, tab.id);
  }
  return (tabs ?? []).filter((tab) => { const key = keyOf(tab); return !key || keep.get(key) === tab.id; });
}

// Shows a tab from any space: its space first, then the tab.
function selectTab(tab) {
  if (!spaces().find((s) => s.id === tab.space)?.active) run("space.select", { id: tab.space });
  run("tab.select", { id: tab.id });
}

// Where focus goes after the tab in view closed. Herdr focuses a neighbour in
// the closed tab's space, which can be another project's tab or a parked one.
// When it did, the bar's own neighbour takes over: the next tab it showed,
// else the one before. before: the bar's tab ids and the tab in view at the
// last draw; live: every tab id now; tabs: what the bar shows now.
export function afterClose(before, focusedNow, live, tabs) {
  if (!before?.active || live.has(before.active) || before.ids.includes(focusedNow)) return null;
  const at = before.ids.indexOf(before.active);
  if (at < 0) return null;
  const order = [...before.ids.slice(at + 1), ...before.ids.slice(0, at).reverse()];
  const id = order.find((x) => live.has(x));
  return id ? tabs.find((t) => t.id === id) ?? null : null;
}

// The tab in view when it just opened and has no project label yet. The projects
// sidebar labels a new tab with the selected project, but the bar can draw before
// it does. Until then (at most NEWCOMER_MS) the bar counts the tab as the selected
// project's, so the start page doesn't flash up and take the keyboard from it.
// seen: the tabs with a terminal at the last draw (null at the first), so a tab whose
// pane arrives a draw after it still counts; held: the last draw's result.
export function newcomer(focusedId, allPanes, terms, pending, seen, held, now = Date.now()) {
  if (!focusedId || !seen) return null;
  const mine = (allPanes ?? []).filter((p) => p.tab === focusedId && p.terminal);
  if (!mine.length || mine.some((p) => projectLabelOf(terms?.get(p.terminal) ?? { address: p.terminal }, pending, now))) return null;
  if (!seen.has(focusedId)) return { id: focusedId, until: now + NEWCOMER_MS };
  return held?.id === focusedId && held.until > now ? held : null;
}

// One draw's look at closing: the neighbour to show (or null) and what the next
// draw goes by. A draw can still name the closed tab as focused; the bar from
// before it then stays the one to go by. shown: what the bar shows now.
export function closeStep(before, focusedNow, live, tabs, shown) {
  const neighbour = afterClose(before, focusedNow, live, tabs);
  if (neighbour) return { neighbour, bar: { ids: before.ids.filter((x) => live.has(x)), active: neighbour.id } };
  if (focusedNow && !live.has(focusedNow)) return { neighbour: null, bar: before };
  return { neighbour: null, bar: { ids: shown.map((x) => x.id), active: shown.some((x) => x.active) ? focusedNow : null } };
}

// Where focus goes when the tab in view got parked or snoozed and was not opened
// on purpose: the bar's next tab after it, else the one before, else its first.
// before: the bar at the last draw; shown: what the bar shows now.
export function awayStep(before, focusedNow, shown) {
  if (!shown.length || shown.some((t) => t.id === focusedNow)) return null;
  const ids = before?.ids ?? [];
  const at = ids.indexOf(focusedNow);
  const order = at < 0 ? [] : [...ids.slice(at + 1), ...ids.slice(0, at).reverse()];
  const id = order.find((x) => shown.some((t) => t.id === x));
  return shown.find((t) => t.id === id) ?? shown[0];
}

// The tabs the bar shows (shownTabs in projects.js), from the host's lists now.
export const visibleTabs = (tabs, all = panes(), terms = new Map(terminals().map((k) => [k.address, k])), pending = shared(INBOX_PENDING), now = Date.now(), keep = shared(TAB_REVEALED)) =>
  shownTabs(tabs, all, terms, pending, now, keep);

// alt-1..9 and the next/prev keys go by the tabs the bar shows, not by every tab.
export function tabFor(command, tabs) {
  const n = SELECT_RE.exec(command);
  if (n) return tabs[Number(n[1]) - 1] ?? null;
  const step = command === "next" ? 1 : command === "prev" ? -1 : 0;
  if (!step || !tabs.length) return null;
  const at = tabs.findIndex((t) => t.active);
  return tabs[((at < 0 ? 0 : at + step) + tabs.length) % tabs.length];
}

// One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
// small events per gesture: a short swipe or one smoothed notch (about 25 px)
// moves one tab, a longer swipe keeps going a tab per 60 px, at most one every
// 100 ms so each shows. Returns "prev", "next" or null.
export function wheelStep(swipe, e, now = Date.now()) {
  if (e.delta_lines) return e.delta_lines.y ? (e.delta_lines.y > 0 ? "prev" : "next") : null;
  const dy = e.delta?.y ?? 0;
  // Phases often arrive only as moves (a macOS touchpad included): a pause or
  // a turn starts a new gesture.
  if (e.touch_phase === "started" || now - swipe.at > 250 || dy * swipe.acc < 0) Object.assign(swipe, { acc: 0, steps: 0 });
  swipe.at = now;
  swipe.acc += dy;
  const need = swipe.steps ? 60 : 20;
  if (Math.abs(swipe.acc) < need || now - swipe.last < 100) return null;
  swipe.acc -= Math.sign(swipe.acc) * need;
  swipe.steps++;
  swipe.last = now;
  return dy > 0 ? "prev" : "next";
}

// A saved object, or {} when the value is missing or corrupt.
export function savedObject(raw) {
  let value;
  try { value = JSON.parse(raw ?? "{}"); } catch { return {}; }
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The tabs at least partly scrolled out of view on each side, nearest first (sheet-tabs).
// ids: what the bar shows, in order; widths: each one's drawn width; off and view: the
// strip's scroll offset and width. null while a tab hasn't been measured yet.
export function hiddenTabs(ids, widths, off, view) {
  const left = [], right = [];
  if (view <= 0) return { left, right };
  let x = 0;
  for (const id of ids) {
    const w = widths.get(id);
    if (w === undefined) return null;
    if (x < off - 1) left.unshift(id);
    else if (x + w > off + view + 1) right.push(id);
    x += w;
  }
  return { left, right };
}

// The hidden tabs' list: rows as high as sheet-tabs draws them, scrolling past nine.
const HIDDEN = { row: 31, pad: 5, rows: 9, max: 310 };

// Each tab's program: its agent's, else its first pane's.
function tabPrograms(allPanes) {
  const programs = new Map();
  for (const p of allPanes) {
    const have = programs.get(p.tab);
    if (!have || (!have.agent && p.program?.agent)) programs.set(p.tab, { program: p.program, agent: Boolean(p.program?.agent) });
  }
  return programs;
}

const tabName = (tab, program) => (tab.named ? tab.name : program?.name ?? "Terminal");

// A program's icon in a tab or a list row; ink: the colour of a one-colour icon.
function programIcon(program, ink) {
  if (BRAND[program?.key]) return svg(BRAND[program.key][0]).size(14).text_color(BRAND[program.key][1]);
  if (program?.tint) return svg(program.icon).size(14).text_color(ink);
  return program?.icon ? image(program.icon).size(14) : null;
}

// A tab's right-click menu. An agent's tab gets the agent's own menu from the
// agents list, so both places offer the same actions.
function tabMenu(c) {
  const agent = panes().find((p) => p.tab === c.id && p.program?.agent && p.terminal);
  if (agent) {
    setShared("agent-list.action", { kind: "menu", address: agent.terminal, at: Date.now() });
    run("agent-list.act");
    return;
  }
  openOverlay({ mod: "menu-org", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: c.space } } });
}

export default class Tabs extends View {
  init(_props, cx) {
    // Opened as the popup that lists the tabs scrolled out of view.
    if (props()?.hidden) {
      this.menu = { ids: props().hidden, at: 0, focus: cx.focus_handle(), scroll: ScrollHandle.new() };
      this.menu.focus.focus();
      return;
    }
    this.pressed = null;
    this.shown = []; // the tab ids the bar shows
    this.widths = new Map(); // tab id -> its drawn width
    this.edges = { left: [], right: [] }; // the tabs out of view (hiddenTabs)
    this.scroll = ScrollHandle.new();
    this.panels = savedObject(localStorage.getItem("panels"));
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    // A snooze that runs out changes nothing the bar watches, so it looks again now and then.
    cx.timer.every(15000, (cx) => { if (window()?.visible !== false) cx.notify(); });
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        const tab = tabFor(command, barTabs());
        if (tab) selectTab(tab);
        cx.notify();
      }
    });
  }

  // The scroll position only settles after layout: look once things have moved.
  measure(cx) {
    if (!this.shown.length || this.measuring) return;
    this.measuring = cx.timer.after(30, (cx) => {
      this.measuring = null;
      const next = hiddenTabs(this.shown, this.widths, this.scroll.offset().x, this.scroll.viewport_size().width);
      const key = (e) => `${e.left}|${e.right}`;
      if (next && key(next) !== key(this.edges)) { this.edges = next; cx.notify(); }
    });
  }

  // The popup behind a hidden-tab count: those tabs, in the bar's order.
  renderMenu(t) {
    const snap = snapshot(), programs = tabPrograms(snap.allPanes);
    const tabs = barTabs(snap).filter((tab) => this.menu.ids.includes(tab.id));
    const long = tabs.length > HIDDEN.rows;
    const close = () => closeOverlay(props().overlay);
    const pick = (tab) => { close(); selectTab(tab); };
    return v_flex().id("hidden-tabs").track_focus(this.menu.focus).w_full().min_h(0).p(HIDDEN.pad).bg(t.popover).text_size(12.8)
      .when(long, (el) => el.h(HIDDEN.max).overflow_y_scrollbar().mode("hover").track_scroll(this.menu.scroll))
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else if ((e.key === "up" || e.key === "down") && tabs.length) {
          this.menu.at = (this.menu.at + (e.key === "down" ? 1 : tabs.length - 1)) % tabs.length;
          if (long) this.menu.scroll.scroll_to_item(this.menu.at);
        } else if (e.key === "enter") { if (tabs[this.menu.at]) pick(tabs[this.menu.at]); }
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(tabs.map((tab, i) => {
        const program = programs.get(tab.id)?.program, pic = programIcon(program, t.muted);
        return h_flex().id(`hidden-tab-${tab.id}`).h(HIDDEN.row).px(8).gap(9).rounded(7).items_center().flex_none()
          .text_color(t.foreground).when(i === this.menu.at, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover)).cursor_pointer()
          .on_click(() => pick(tab))
          .child(div().size(14).flex_none().when(Boolean(pic), (el) => el.child(pic)))
          .child(div().flex_1().min_w(0).truncate().child(tabName(tab, program)))
          .when(tab.status === "working", (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(GRID.spinner).flex_none().text_color(t.working).spin(900)))
          .when(tab.status === "blocked" || tab.status === "done", (el) => el.child(div().size(GRID.dot).flex_none().rounded(4).bg(t[tab.status])));
      }));
  }

  // The side panel is remembered per project: switching shows that project's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(key, panel, body, enabled) {
    if (!key || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (key !== this.panelKey) {
      const first = this.panelKey === undefined;
      this.panelKey = key; this.pending = null;
      if (!(first && !(key in this.panels))) {
        const stored = this.panels[key] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[key] === now) return;
    this.panels[key] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  // The main area shows the start page while the selected project has no tab.
  // Layouts without the main stack keep showing the tab.
  syncMain(stack, want, now = Date.now()) {
    if (!stack?.children?.some((c) => c.id === want)) return;
    if ((stack.active ?? stack.children[0]?.id) === want) { this.mainWant = null; return; }
    // The layout follows a moment later; until then, renders don't ask again.
    if (this.mainWant?.want === want && now < this.mainWant.until) return;
    this.mainWant = { want, until: now + 1000 };
    run("layout.select", { stack: MAIN_STACK, child: want });
    if (want === MAIN_START) setShared(PROJECT_START_SHOWN, now);
  }

  render(cx) {
    const t = theme();
    if (this.menu) return this.renderMenu(t);
    const snap = snapshot();
    const live = new Set(snap.allSpaces.flatMap((s) => s.tabs.map((x) => x.id)));
    const nowFocused = focusedTab(snap.allSpaces);
    this.newTab = newcomer(nowFocused, snap.allPanes, snap.terms, shared(PROJECT_PENDING), this.seenTabs, this.newTab);
    this.seenTabs = new Set(snap.allPanes.filter((p) => p.terminal).map((p) => p.tab));
    let tabs = selectedTabs(snap);
    if (this.newTab && !tabs.some((x) => x.id === this.newTab.id)) {
      const space = snap.allSpaces.find((s) => s.tabs.some((x) => x.id === this.newTab.id));
      const tab = space?.tabs.find((x) => x.id === this.newTab.id);
      if (tab) tabs = [...tabs, { ...tab, active: true, space: space.id, machine: space.machine ?? null }];
    }
    // A parked tab in view stays only when it was opened on purpose.
    const parked = Boolean(nowFocused) && !shownTabs([{ id: nowFocused }], snap.allPanes, snap.terms, shared(INBOX_PENDING)).length;
    const ask = shared(TAB_REVEAL);
    const askTab = ask && snap.allPanes.find((p) => p.pane === ask.pane)?.tab;
    this.reveal = revealStep(this.reveal, nowFocused, live, parked, askTab ? { tab: askTab, at: ask.at } : null);
    const keep = this.reveal.revealed;
    if ((shared(TAB_REVEALED) ?? null) !== keep) cx.timer.after(0, () => setShared(TAB_REVEALED, keep));
    const shown = barTabs(snap, tabs, keep);
    // Each tab's program, from the one pane read.
    const programs = tabPrograms(snap.allPanes);
    // The tab in view just closed and focus left the bar: show the bar's neighbour.
    const before = this.lastBar;
    const step = closeStep(before, nowFocused, live, tabs, shown);
    // The tab in view was put away: show the bar's neighbour instead.
    const away = !step.neighbour && parked && !keep && live.has(nowFocused) ? awayStep(before, nowFocused, shown) : null;
    const neighbour = step.neighbour ?? away;
    this.lastBar = away ? { ids: shown.map((x) => x.id), active: away.id } : step.bar;
    if (neighbour) selectTab(neighbour);
    // Keep the active tab in view: index into the tabs the bar shows.
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const sheet = selected ? sheetColor(snap.allPanes, selected) : null;
    const sheetInk = sheet && inkOn(sheet);
    const closeInk = sheet && mix(sheet, sheetInk, 0.78);
    const foot = (side) => svg(`mods/agent-tabs/foot-${side}.svg`).size(9).absolute().bottom(0).text_color(sheet ?? t.background);
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, i) => {
      const program = programs.get(c.id)?.program;
      const ink = c.active ? sheetInk ?? t.foreground : t.muted;
      const pic = programIcon(program, ink);
      const tab = h_flex().id(`tab-${c.id}`).h(TAB_HEIGHT).px(13).gap(7).rounded_t(9).items_center().flex_none().text_size(12)
        .when(c.active, el => el.bg(sheet ?? t.background).font_medium())
        .when(!(c.active && sheet), el => el.hover(s => s.bg(t.hover)))
        .text_color(ink)
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          // Tabs only move within their own space.
          const space = spaces().find((s) => s.id === c.space);
          if (from !== null && from !== i && shown[from]?.space === c.space && space) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else selectTab(c);
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); tabMenu(c); })
        .when(Boolean(pic), el => el.child(div().flex_none().opacity(c.active ? 1 : 0.6).child(pic)))
        .child(div().min_w(0).max_w(170).truncate().child(tabName(c, program)))
        .when(Boolean(c.zoomed), el => el.child(svg("mods/pane/unzoom.svg").size(12).flex_none().text_color(t.accent)))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(GRID.spinner).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(GRID.dot).flex_none().rounded(4).bg(t[c.status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).flex_none().text_color(closeInk ?? t.dim).hover(s => s.text_color(ink))
          .tooltip("Close tab").on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
      // The active tab stands on the sheet: a foot on each side curves it into the sheet.
      return h_flex().id(`tab-slot-${c.id}`).relative().h(TAB_HEIGHT).items_start().flex_none()
        .when(c.active, el => el.px(9))
        // A rename or status dot on this or an earlier tab can push the active one out.
        .on_size_change((size, cx) => {
          this.widths.set(c.id, size.width / settings().zoom);
          if (i <= active) { this.scroll.scroll_to_item(active); cx.notify(); }
          this.measure(cx);
        })
        .child(tab)
        .when(c.active, el => el.child(foot("left").left(0)).child(foot("right").right(0)));
    };
    // Which tabs are out of view: measured again when the tabs or the one in view change.
    this.shown = shown.map((tab) => tab.id);
    const ids = new Set(this.shown);
    for (const id of this.widths.keys()) if (!ids.has(id)) this.widths.delete(id);
    if (!shown.length) {
      this.measuring?.cancel();
      this.measuring = null;
      this.edges = { left: [], right: [] };
    }
    const shape = `${this.shown}|${selected}`;
    if (shape !== this.shape) { this.shape = shape; this.measure(cx); }
    const hiddenLeft = this.edges.left.filter((id) => ids.has(id)), hiddenRight = this.edges.right.filter((id) => ids.has(id));
    // How many tabs are off that side; a click lists them.
    const more = (side, hidden) => div().h(TAB_HEIGHT).self_end().flex_none().flex().items_center().when(side === "left", el => el.mr(4)).when(side === "right", el => el.ml(4).mr(6))
      .child(h_flex().id(`more-${side}`).h(22).px(7).items_center().rounded_full().text_size(11).font_medium()
        .bg(t.raised).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .accessibility_label(`${hidden.length} more tabs`).tooltip(`${hidden.length} more`)
        .on_mouse_down("left", stop).on_click(() => openOverlay({ mod: "agent-tabs", kind: "popup", width: 240,
          height: Math.min(HIDDEN.max, hidden.length * HIDDEN.row + 2 * HIDDEN.pad), props: { hidden } }))
        .child(side === "left" ? `‹ ${hidden.length}` : `${hidden.length} ›`));
    // The strip fades out where it goes on. `window` here is Herdr's, not the global that paints.
    const rect = () => PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build();
    const fade = (side) => div().absolute().top(0).h_full().w(36).when(side === "left", el => el.left(0)).when(side === "right", el => el.right(0))
      .child(globalThis.window.paint_path(rect(), Background.linear_gradient(side === "left" ? 270 : 90, `${t.chrome}00`, t.chrome)).absolute().top(0).left(0).size_full());
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(11, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 11;
    // With the sidebar gone the sheet would touch the window's edge: give it the same margin as on the right.
    const leftMargin = find(root, "sheet-left-margin");
    if (leftMargin && Boolean(leftMargin.hidden) === Boolean(sidebar?.hidden)) run(sidebar?.hidden ? "layout.show" : "layout.hide", { id: "sheet-left-margin" });
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const enabled = shared("workspace.panels") ?? ["files", "changes"];
    this.syncPanel(shared(PROJECT_SELECTED) ?? GENERAL, panel, body, enabled);
    // Parked tabs don't keep the tab in view: with none shown, the start page shows.
    this.syncMain(find(root, MAIN_STACK), mainChild(neighbour ? [neighbour] : shown));
    const panelButton = (id, label, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => {
          if (on) run("layout.hide", { id: "panel" });
          else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
        }).child(svg(icon).size(14)).child(label);
    };
    // The controls sit on the tabs' line, at the bottom of the row; the sheet below has no line between.
    // At least 11px on the left, the sheet's corner radius, so the first tab's foot clears it.
    return h_flex().size_full().min_w(0).pl(lightsPadding).pr(12).gap(3).bg(t.chrome)
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel((e, cx) => {
        const step = wheelStep(this.swipe, e);
        const tab = step && tabFor(step, shown);
        if (tab) selectTab(tab);
        this.measure(cx);
      })
      // With the sidebar hidden its own toggle goes too: a button here brings it back (as sheet-tabs).
      .when(Boolean(sidebar?.hidden), el => el.child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()
        .child(div().id("restore-sidebar").size(28).flex_none().flex().items_center().justify_center().rounded(6)
          .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Show sidebar")
          .on_mouse_down("left", stop).on_click(() => run("layout.show", { id: "sidebar" }))
          .child(svg("mods/workspace-chrome/sidebar.svg").size(15)))))
      // The strip scrolls; a count on each side says how many tabs are out of view there.
      .when(hiddenLeft.length > 0, el => el.child(more("left", hiddenLeft)))
      .child(div().relative().flex_1().min_w(0).h_full()
        .child(h_flex().id("tab-scroll").h_full().items_end().overflow_x_scroll().track_scroll(this.scroll)
          .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } this.measure(cx); })
          .children(shown.map(item)))
        .when(hiddenLeft.length > 0, el => el.child(fade("left")))
        .when(hiddenRight.length > 0, el => el.child(fade("right"))))
      .when(hiddenRight.length > 0, el => el.child(more("right", hiddenRight)))
      .child(h_flex().id("tab-controls").h(TAB_HEIGHT).self_end().flex_none().items_center().gap(3)
      // A split button: + opens a terminal in the shown space, the chevron the New menu.
      .child(h_flex().id("tab-new-split").h(26).flex_none().items_center().rounded(6)
        .on_mouse_down("left", stop)
        .child(div().id("tab-new").w(24).h_full().flex().items_center().justify_center().rounded_l(6).text_color(t.dim)
          .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("New terminal")
          .on_click(() => run("tab.new", { space: spaces().find((s) => s.active)?.id })).child("+"))
        .child(div().id("tab-new-menu").w(16).h_full().flex().items_center().justify_center().rounded_r(6).text_color(t.dim)
          .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("New…")
          .on_click(() => openOverlay({ mod: "new-menu-org", kind: "popup", width: 250, height: 512 }))
          .child(svg("mods/workspace-chrome/chevron-down.svg").size(11))))
      // The tab-actions menu; off in the Mods panel hides the button. Height: 31 per action, plus 10.
      .when(!(shared("mods.off") ?? []).includes("tab-actions"), el => el.child(button("tab-actions", svg("mods/tab-actions/more.svg").size(16),
        () => openOverlay({ mod: "tab-actions", kind: "popup", width: 250, height: 41 }))))
      .when(enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
      .when(enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close")))));
  }
}
