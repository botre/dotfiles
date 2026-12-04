// Back and Forward through the tabs you looked at, like a browser: two arrows at the left of
// the status bar, alt-shift-left and alt-shift-right, and Alt with the mouse's side buttons.
// Right-click an arrow for the recent tabs, each with its project. A step is a tab; focusing
// another pane inside it only updates what the step comes back to (history.js). Parked and
// snoozed tabs are skipped, as the tab bar hides them. Going to another project's tab moves the
// projects sidebar there, as any focus change does. The history is kept in localStorage, so it
// survives restarts, layout switches and reloads.
// Ported from PostHog's MIT-licensed back-forward mod, by way of Herdr Power Tools (LICENSE).

import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, closeOverlay, focused, nextCommand, openOverlay, panes, props, run, shared, spaces, terminals, theme } from "herdr";
import { GENERAL, PROJECT_LIST, PROJECT_PENDING, INBOX_PENDING, MENU, generalProject, liveProjects, tabProjects, shownTabs, pickerHeight } from "./projects.js";
import * as H from "./history.js";

const STORE = "history";
// The popup shows this many rows, then scrolls.
const RECENT_ROWS = 10;

// The tabs that can be shown now: every tab, less parked and snoozed ones (the tab in view stays).
export function reachableTabs(allSpaces, allPanes, terms, pending, focusedTab) {
  const tabs = allSpaces.flatMap((s) => (s.tabs ?? []).map((t) => ({ ...t, active: t.id === focusedTab })));
  return new Set(shownTabs(tabs, allPanes, terms, pending).map((t) => t.id));
}

// A recent tab's row: its name (or its program's, when nobody named it) and its project's.
export function recentRows(recent, allSpaces, allPanes, terms, projects, pending) {
  const known = new Set(liveProjects(projects).map((p) => p.id));
  const byTab = tabProjects(allSpaces, allPanes, terms, known, pending);
  const names = new Map(liveProjects(projects).map((p) => [p.id, p.name || p.id]));
  return recent.map((r) => {
    const space = allSpaces.find((s) => s.id === r.space);
    const tab = space?.tabs?.find((t) => t.id === r.tab);
    if (!tab) return null;
    const program = allPanes.find((p) => p.tab === tab.id && p.program?.name)?.program?.name;
    const project = byTab.get(tab.id) ?? GENERAL;
    return { ...r, name: tab.named ? tab.name : program ?? "Terminal", project: project === GENERAL ? generalProject().name : names.get(project) ?? project };
  }).filter(Boolean);
}

const snapshot = () => ({ allSpaces: spaces(), allPanes: panes(), terms: new Map(terminals().map((k) => [k.address, k])) });
const reachableNow = (snap = snapshot()) => reachableTabs(snap.allSpaces, snap.allPanes, snap.terms, shared(INBOX_PENDING), focused()?.tab);

// Shows a tab from any space: its space first, then the tab.
function showTab(space, tab) {
  if (focused()?.space !== space) run("space.select", { id: space });
  run("tab.select", { id: tab });
}

export default class BackForward extends View {
  init(_p, cx) {
    const p = props();
    if (p?.recent) {
      this.menu = p;
      this.at = 0;
      this.handle = cx.focus_handle();
      this.handle.focus();
      return;
    }
    this.history = checking() ? H.create() : H.load(localStorage.getItem(STORE));
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "back" || command === "forward") this.go(command === "back" ? -1 : 1);
        cx.notify();
      }
    });
  }

  keep() {
    if (!checking()) localStorage.setItem(STORE, H.save(this.history));
  }

  go(direction) {
    // A copy of the destination: renders between these commands may already change the step.
    const target = H.start(this.history, direction, reachableNow(), Date.now());
    if (!target) return;
    showTab(target.space, target.tab);
    if (target.pane && panes().some((p) => p.tab === target.tab && p.pane === target.pane)) run("pane.focus", { pane: target.pane });
  }

  // Alt with a side button anywhere in the window; over the arrows, the side button alone.
  sideButton(e, cx, needAlt) {
    const m = e.modifiers;
    if (e.button !== "back" && e.button !== "forward") return;
    if ((needAlt && !m.alt) || m.shift || m.control || m.platform || m.function) return;
    cx.stop_propagation();
    this.go(e.button === "back" ? -1 : 1);
  }

  openRecent(position) {
    const snap = snapshot();
    const recent = H.recentTabs(this.history, reachableNow(snap), 50);
    const rows = Math.max(1, Math.min(recent.length, RECENT_ROWS));
    openOverlay({ mod: "back-forward", kind: "popup", at: position, width: 300, height: pickerHeight(rows), props: { recent } });
  }

  renderRecent(t) {
    const snap = snapshot();
    const rows = recentRows(this.menu.recent, snap.allSpaces, snap.allPanes, snap.terms, shared(PROJECT_LIST) ?? [], shared(PROJECT_PENDING));
    const current = focused()?.tab;
    this.at = Math.min(this.at, Math.max(0, rows.length - 1));
    const choose = (r) => { closeOverlay(this.menu.overlay); if (r) showTab(r.space, r.tab); };
    const shown = Math.max(1, Math.min(rows.length, RECENT_ROWS));
    return v_flex().id("recent-tabs").track_focus(this.handle).size_full().justify_center().min_h(0).p(MENU.pad).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down" && rows.length) this.at = (this.at + 1) % rows.length;
        else if (e.key === "up" && rows.length) this.at = (this.at + rows.length - 1) % rows.length;
        else if (e.key === "enter") choose(rows[this.at]);
        else if (e.key === "escape") closeOverlay(this.menu.overlay);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(div().px(8).pt(8).h(MENU.heading).flex_none().text_size(11).text_color(t.dim).child("Recent tabs"))
      .child(v_flex().id("recent-list").flex_none().h(shown * MENU.row + (shown - 1) * MENU.gap).gap(MENU.gap).overflow_y_scrollbar()
        .when(!rows.length, (el) => el.child(div().px(8).h(MENU.row).flex().items_center().text_color(t.dim).child("No recent tabs")))
        .children(rows.map((r, i) => h_flex().id(`recent-${r.tab}`).h(MENU.row).px(8).gap(9).flex_none().rounded(MENU.radius).items_center()
          .cursor_pointer().text_color(t.foreground)
          .when(i === this.at, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click(() => choose(r))
          .child(div().w(13).flex_none().when(r.tab === current, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(13).text_color(t.accent))))
          .child(div().flex_1().min_w(0).truncate().child(r.name))
          .child(div().flex_none().max_w(110).truncate().text_size(11).text_color(t.dim).child(r.project)))));
  }

  button(t, id, icon, direction, label, reachable) {
    const enabled = H.nextIndex(this.history, direction, reachable) !== null;
    return div().id(id).size(22).flex_none().flex().items_center().justify_center().rounded(6)
      .text_color(enabled ? t.muted : t.dim).opacity(enabled ? 1 : 0.5)
      .when(enabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .tooltip(`${label} · Right-click for recent tabs`)
      .on_mouse_down("right", (e, cx) => { cx.stop_propagation(); this.openRecent(e.position); })
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(() => this.go(direction))
      .child(svg(`mods/workspace-chrome/${icon}.svg`).size(14));
  }

  render() {
    const t = theme();
    if (this.menu) return this.renderRecent(t);
    // Render runs on every focus change, so this is where the history follows along.
    if (H.follow(this.history, focused(), Date.now())) this.keep();
    const reachable = reachableNow();
    return h_flex().size_full().pl(8).gap(2).items_center().bg(t.chrome).border_t(1).border_color(t.border)
      .on_mouse_down_out((e, cx) => this.sideButton(e, cx, true))
      .on_mouse_down("back", (e, cx) => this.sideButton(e, cx, false))
      .on_mouse_down("forward", (e, cx) => this.sideButton(e, cx, false))
      .child(this.button(t, "back", "chevron-left", -1, "Back", reachable))
      .child(this.button(t, "forward", "chevron-right", 1, "Forward", reachable));
  }
}
