// The sidebar footer: every machine with its status (this computer first), Add
// machine, a divider, then Settings. Clicking a machine opens its menu.
//
// One copy sits in the footer and does the work. Copies opened with props
// { menu: name } or { rename: name } are the menu and the rename dialog; they
// hand their choice to the footer copy (shared ACTION + "machines.act"),
// since a popup's tasks end when it closes. Forget asks first through the
// confirm dialog, which runs "machines.act" too.

import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { theme, run, hc, exec, props, layout, machines, spaces, shared, setShared, updates, notify, openOverlay, closeOverlay, nextCommand, checking, window } from "herdr";
import { machineRows, machineMenu, menuHeight, footerHeight, STATUS_WORD, FOOTER, confirmHeight, LOAD_SCRIPT, parseLoad, loadTip, HIGH, DISK_FULL } from "./model.js";

const ACTION = "machines.action";
const LIST = "machines.list";
const FOOTER_ID = "sidebar-footer";
// hc's machine list changes rarely; states also follow machines() at once.
const POLL = 15000;
// Each ready machine's CPU, memory and disk: { "": load, name: load }. The agents list's
// Move to machine picker reads it too.
const LOAD = "machines.load";
// The load table's columns, with the icons of GNOME's system-monitor extension (CC0)
// and Adwaita, as the top bar shows them.
const LOAD_COLUMNS = [
  { key: "disk", name: "Disk", icon: "mods/machines/disk.svg" },
  { key: "cpu", name: "CPU", icon: "mods/machines/cpu.svg" },
  { key: "mem", name: "RAM", icon: "mods/machines/memory.svg" },
];
// Room for "100%" at 11px, and the space between columns.
const LOAD_WIDTH = 28;
const LOAD_GAP = 6;
const LOAD_EVERY = 30000;
// The sidebar lists' icon and status slots (GRID.icon, GRID.status).
const SLOT = 18;
const ICON = (name) => (name === "log-in" || name === "refresh" ? `mods/machines/${name}.svg` : `mods/workspace-chrome/${name}.svg`);

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, as workspace-chrome has it.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

const rowsNow = () => machineRows(machines(), shared(LIST) ?? []);

export default class Machines extends View {
  init(_props, cx) {
    const p = props() ?? {};
    if (p.menu !== undefined) {
      this.handle = cx.focus_handle();
      this.handle.focus();
      this.at = 0;
      return;
    }
    if (p.rename) return this.initRename(p, cx);
    if (checking()) return;
    cx.spawn(async (cx) => this.load(cx));
    cx.timer.every(POLL, (cx) => { if (window()?.visible !== false) cx.spawn(async (cx) => this.load(cx)); });
    cx.spawn(async (cx) => this.measure(cx));
    cx.timer.every(LOAD_EVERY, (cx) => { if (window()?.visible !== false) cx.spawn(async (cx) => this.measure(cx)); });
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        try { if (command === "act") await this.act(cx); } catch (e) { notify({ title: "Machines", body: String(e), level: "error" }); }
        cx.notify();
      }
    });
  }

  async load(cx) {
    const r = await hc(["machine", "ls", "--json"]).catch(() => null);
    if (r?.code !== 0) return;
    try {
      const list = JSON.parse(r.stdout).machines ?? [];
      if (JSON.stringify(list) === JSON.stringify(shared(LIST) ?? [])) return;
      setShared(LIST, list);
      cx.notify();
    } catch { /* the last list stays */ }
  }

  // Every ready machine at once; one that doesn't answer drops out until it does.
  async measure(cx) {
    if (this.measuring) return;
    this.measuring = true;
    try {
      const ready = rowsNow().filter((m) => m.status === "ready");
      const loads = await Promise.all(ready.map(async (m) => {
        const r = await exec("sh", ["-c", LOAD_SCRIPT], { on: m.name, timeout: 10000 }).catch(() => null);
        return [m.name ?? "", r?.code === 0 ? parseLoad(r.stdout) : null];
      }));
      setShared(LOAD, Object.fromEntries(loads.filter(([, l]) => l && (l.cpu !== undefined || l.mem !== undefined))));
      cx.notify();
    } finally { this.measuring = false; }
  }

  // The load columns as a table: the heading shows each column's icon once, and a
  // row only its numbers, right-aligned in fixed widths so they line up. Orange above
  // HIGH. The disk column is there only while some machine's disk is nearly full.
  loadColumns(loads) {
    const all = Object.values(loads ?? {});
    return LOAD_COLUMNS.filter((c) => c.key !== "disk" || all.some((l) => l.disk >= DISK_FULL));
  }

  loadHeading(t, cols) {
    return h_flex().flex_none().gap(LOAD_GAP).items_center()
      .children(cols.map((c) => h_flex().id(`load-head-${c.key}`).w(LOAD_WIDTH).justify_end().tooltip(c.name)
        .child(svg(c.icon).size(12).text_color(t.dim))));
  }

  loadView(t, m, load, cols) {
    return h_flex().id(`load-${m.name ?? "here"}`).flex_none().gap(LOAD_GAP).text_size(11).items_center().tooltip(loadTip(m.label, load))
      .children(cols.map((c) => div().w(LOAD_WIDTH).text_right()
        .text_color(load[c.key] >= HIGH ? t.working : t.muted).child(load[c.key] === undefined ? "" : `${load[c.key]}%`)));
  }

  // --- Actions, in the footer copy ------------------------------------------

  async act(cx) {
    const a = shared(ACTION);
    // Forget waits on the confirm dialog, so its hand-off lives longer.
    if (!a || Date.now() - a.at > 120000) return;
    setShared(ACTION, null);
    const name = a.machine ?? null;
    if (a.kind === "login") return this.login(name);
    const call = async (args, done, failed) => {
      const r = await hc(args).catch((e) => ({ code: 1, stderr: String(e) }));
      if (r.code === 0) notify({ title: done, level: "success", timeout: 3000 });
      else notify({ title: failed, body: r.stderr?.trim() || undefined, level: "error" });
      await this.load(cx);
    };
    if (a.kind === "update") {
      notify({ title: `Updating herdr-core on ${name}…`, timeout: 3000 });
      return call(["machine", "update", name], `Updated herdr-core on ${name}`, `Couldn't update ${name}`);
    }
    if (a.kind === "rename" && a.to && a.to !== name) return call(["machine", "rename", name, a.to], `Renamed ${name} to ${a.to}`, `Couldn't rename ${name}`);
    if (a.kind === "forget") return call(["machine", "rm", name], `Forgot ${name}`, `Couldn't forget ${name}`);
  }

  // Logging in asks for a password or code, so it runs in a terminal here.
  login(name) {
    const argv = ["hc", "machine", "login", name];
    const space = spaces().find((s) => !s.machine);
    if (space) run("tab.new", { space: space.id, name: `Log in to ${name}`, argv });
    else run("space.new", { machine: "", tab: `Log in to ${name}`, argv });
  }

  openMenu(row) {
    const items = machineMenu(row);
    if (!items.length) return;
    openOverlay({ mod: "machines", kind: "popup", width: 230, height: menuHeight(items), props: { menu: row.name ?? "" } });
  }

  // --- Menu -----------------------------------------------------------------

  choose(it, name, overlay) {
    if (!it?.enabled) return;
    closeOverlay(overlay);
    const hand = (kind) => { setShared(ACTION, { kind, machine: name, at: Date.now() }); };
    if (it.id === "rename") return openOverlay({ mod: "machines", kind: "dialog", width: 380, height: 170, props: { rename: name } });
    if (it.id === "forget") {
      hand("forget");
      const title = `Forget ${name}?`;
      const detail = "Herdr stops reaching it. Its terminals keep running there, and you can add it again.";
      return openOverlay({ mod: "confirm", kind: "dialog", width: 380, height: confirmHeight(title, detail, 380), props: {
        title, detail, command: { name: "machines.act" },
      } });
    }
    hand(it.id);
    run("machines.act");
  }

  renderMenu(p) {
    const t = theme();
    const name = p.menu === "" ? null : p.menu;
    const row = rowsNow().find((r) => r.name === name) ?? { name, label: name, status: "unreachable" };
    const items = machineMenu(row);
    const live = items.map((it, i) => (it.enabled ? i : -1)).filter((i) => i >= 0);
    if (!live.includes(this.at)) this.at = live[0] ?? 0;
    return v_flex().id("machine-menu").track_focus(this.handle).size_full().justify_center().min_h(0).p(5).gap(2).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        const k = live.indexOf(this.at);
        if (e.key === "down" && live.length) this.at = live[(k + 1) % live.length];
        else if (e.key === "up" && live.length) this.at = live[(k + live.length - 1) % live.length];
        else if (e.key === "enter") this.choose(items[this.at], name, p.overlay);
        else if (e.key === "escape") closeOverlay(p.overlay);
        else return;
        cx.notify();
      })
      .children(items.map((it, i) => it.divider
        ? div().mx(7).my(4).h(1).flex_none().bg(t.border)
        : h_flex().id(`mm-${it.id}`).h(31).px(8).gap(9).flex_none().rounded(7).items_center()
          .text_color(!it.enabled ? t.dim : it.danger ? t.blocked : t.foreground)
          .when(i === this.at && it.enabled, (el) => el.bg(t.selected))
          .when(it.enabled, (el) => el.hover((s) => s.bg(t.hover)))
          .on_click(() => this.choose(it, name, p.overlay))
          .child(svg(ICON(it.icon)).size(14).flex_none().text_color(it.danger && it.enabled ? t.blocked : t.muted))
          .child(div().flex_1().truncate().child(it.label))));
  }

  // --- Rename dialog --------------------------------------------------------

  initRename(p, cx) {
    this.input = InputState.new({ value: p.rename });
    this.input.set_selected_range({ start: 0, end: p.rename.length });
    this.input.on("submit", () => this.rename());
    this.input.focus();
    cx.timer.after(300, () => this.input.focus());
    this.handle = cx.focus_handle();
  }

  rename() {
    const p = props() ?? {};
    const to = this.input.value().trim();
    closeOverlay(p.overlay);
    if (!to || to === p.rename) return;
    setShared(ACTION, { kind: "rename", machine: p.rename, to, at: Date.now() });
    run("machines.act");
  }

  renderRename(p) {
    const t = theme();
    const button = (id, text, primary, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12).font_medium().cursor_pointer()
      .hover((s) => s.opacity(0.88)).on_click(action).child(text);
    return v_flex().id("machine-rename").track_focus(this.handle).w_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(p.overlay); cx.stop_propagation(); } })
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().child(`Rename ${p.rename}`))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().pt(6).pb(10).text_size(11).text_color(t.dim).child("Addresses with the old name stop working."))
      .child(Input.new(this.input).h(36).px(10).rounded(8).border_1().border_color(t.accent).bg(t.background).text_size(12.8).text_color(t.foreground))
      .child(h_flex().pt(16).gap(8).justify_end()
        .child(button("mr-cancel", "Cancel", false, () => closeOverlay(p.overlay)))
        .child(button("mr-save", "Rename", true, () => this.rename())));
  }

  // --- Footer ---------------------------------------------------------------

  render() {
    const p = props() ?? {};
    if (p.menu !== undefined) return this.renderMenu(p);
    if (p.rename) return this.renderRename(p);
    const t = theme();
    const collapsed = narrow();
    const rows = rowsNow();
    const loads = shared(LOAD) ?? {};
    // The footer grows with the machines: its height lives in the layout.
    const want = footerHeight(rows.length, collapsed);
    const node = find(layout(), FOOTER_ID);
    if (node && node.size?.px !== want && this.asked !== want) {
      this.asked = want;
      run("layout.resize", { id: FOOTER_ID, px: want });
    }
    const dotColor = { ready: t.ansi2, login: t.ansi3, connecting: t.dim, unreachable: t.unknown ?? t.dim };
    const dot = (status) => div().size(7).flex_none().rounded_full().bg(dotColor[status]);
    const row = (id, icon, label, opts = {}) => h_flex().id(id).h(FOOTER.row).px(8).gap(9).flex_none().items_center().rounded(8)
      .when(collapsed, (el) => el.relative().w(32).px(0).justify_center().tooltip(opts.tooltip ?? label))
      .text_color(opts.dim ? t.dim : t.muted)
      .when(Boolean(opts.action), (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().on_click(opts.action))
      // The icon and status slots are as wide as the lists' above, so both line up.
      .child(h_flex().w(SLOT).flex_none().justify_center().child(svg(ICON(icon)).size(14)))
      .when(!collapsed, (el) => el.child(div().flex_1().min_w(0).truncate().child(label)));
    // Settings has a dot while an update can be downloaded or installed, not while Herdr fetches it itself.
    const { app, mode } = updates();
    const update = Boolean(app.ready || (app.available && !(mode === "auto" && app.downloading)));
    const ready = div().size(6).rounded_full().bg(t.accent);
    // Machines first, a divider, then Settings at the bottom. The divider runs the sidebar's
    // full width, as the lines above the agents and this footer do; the rows keep an 8px inset.
    const cols = this.loadColumns(loads);
    // The heading's icons only over rows that show numbers.
    const shownLoads = rows.some((m) => !STATUS_WORD[m.status] && loads[m.name ?? ""]);
    const group = () => v_flex().w_full().gap(FOOTER.gap).px(8).when(collapsed, (el) => el.px(0).items_center());
    return v_flex().size_full().bg(t.chrome).border_t(1).border_color(t.border).pt(FOOTER.padTop).pb(FOOTER.padBottom).gap(FOOTER.gap).text_size(13)
      .when(collapsed, (el) => el.items_center())
      .child(group()
        .when(!collapsed, (el) => el.child(h_flex().h(FOOTER.heading).flex_none().items_end().px(8).pb(5).gap(9)
          .text_size(11).font_medium().text_color(t.dim).child(div().flex_1().child("Machines"))
          .when(shownLoads, (el) => el.child(this.loadHeading(t, cols)).child(div().w(SLOT).flex_none()))))
        .children(rows.map((m) => {
          const word = STATUS_WORD[m.status];
          return row(`machine-${m.name ?? "here"}`, m.name === null ? "monitor" : "server", m.label, {
            tooltip: word ? `${m.label}: ${word.toLowerCase()}` : m.label,
            // This computer has no menu.
            action: machineMenu(m).length ? () => this.openMenu(m) : null,
          })
            .when(!collapsed && Boolean(word), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(word)))
            .when(!collapsed && !word && Boolean(loads[m.name ?? ""]), (el) => el.child(this.loadView(t, m, loads[m.name ?? ""], cols)))
            .child(collapsed ? dot(m.status).absolute().top(5).right(6) : h_flex().w(SLOT).flex_none().justify_center().child(dot(m.status)));
        }))
        .child(row("machine-add", "plus", "Add machine", { dim: true, action: () => run("mod.open", { name: "machine-add" }) })))
      .child(div().h(1).my((FOOTER.divider - 1) / 2).flex_none().bg(t.border).when(collapsed, (el) => el.w(28)).when(!collapsed, (el) => el.w_full()))
      .child(group().child(row("settings", "settings", "Settings", { action: () => run("app.settings") })
        .when(update, (el) => el.child(collapsed ? ready.absolute().top(5).right(6) : ready))));
  }
}
