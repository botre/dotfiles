// Scheduled prompts: each starts Claude Code on a prompt, on a cron schedule,
// in a fresh worktree of a project. ~/scripts/herdr-automations owns the list
// and a user timer runs it every minute; this dialog lists the automations
// and changes them through it. Opened from a project's menu, it shows that
// project's automations; opened on its own, all of them.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { theme, exec, home, shared, props, closeOverlay, notify } from "herdr";
import { PRESETS, describe, lastRun, nextText, titleOf } from "./model.js";

const PROJECT_LIST = "projects.list";
const script = () => `${home()}/scripts/herdr-automations`;

export default class Automations extends View {
  init(p, cx) {
    this.project = p?.project ?? null;
    this.data = null;
    this.error = "";
    this.form = null;
    this.busy = null;
    this.confirm = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.call(["list"], cx);
  }

  // Runs the script; a change prints the new listing, which replaces ours.
  call(args, cx, after) {
    cx.spawn(async (cx) => {
      try {
        const r = await exec(script(), args, { timeout: 180000 });
        let out = null;
        try { out = JSON.parse(r.stdout); } catch {}
        // A failed run still prints its entry, with the reason.
        if (r.code !== 0 && !out?.result) throw new Error(r.stderr.trim() || "The automations script failed.");
        if (out.automations) this.data = out;
        this.error = "";
        after?.(out, cx);
      } catch (e) {
        this.error = String(e?.message ?? e);
        if (this.form) this.form.error = this.error;
      }
      this.busy = null;
      cx.notify();
    });
  }

  projects() {
    return (shared(PROJECT_LIST) ?? []).filter((x) => !x.deleted);
  }

  projectName(id) {
    return this.projects().find((x) => x.id === id)?.name ?? id;
  }

  openForm(auto, cx) {
    const field = (placeholder, value) => {
      const state = InputState.new({ placeholder, value });
      state.on("change", (_e, cx) => { if (this.form) this.form.error = ""; cx.notify(); });
      state.on("submit", (_e, cx) => this.save(cx));
      return state;
    };
    const prompt = TextareaState.new({ placeholder: "What the agent does on each run", value: auto?.prompt ?? "", rows: 6 });
    prompt.on("change", (_e, cx) => { if (this.form) this.form.error = ""; cx.notify(); });
    this.form = {
      id: auto?.id ?? null,
      project: auto?.project ?? this.project ?? this.projects()[0]?.id ?? null,
      name: field("Name (default: the prompt's first line)", auto?.name ?? ""),
      schedule: field("minute hour day month weekday", auto?.schedule ?? PRESETS[0].schedule),
      prompt,
      error: "",
    };
    cx.timer.after(50, () => (auto ? this.form?.prompt : this.form?.name)?.focus());
    cx.notify();
  }

  closeForm(cx) {
    for (const k of ["name", "schedule", "prompt"]) this.form?.[k]?.release();
    this.form = null;
    this.handle.focus();
    cx.notify();
  }

  save(cx) {
    const f = this.form;
    if (!f || this.busy) return;
    const auto = { id: f.id, project: f.project, name: f.name.value(), schedule: f.schedule.value(), prompt: f.prompt.value() };
    this.busy = "save";
    cx.notify();
    this.call(["save", JSON.stringify(auto)], cx, (_out, cx) => this.closeForm(cx));
  }

  runNow(auto, cx) {
    this.busy = `run-${auto.id}`;
    cx.notify();
    // A run answers with its own entry; the listing follows.
    this.call(["run", auto.id], cx, (entry, cx) => {
      notify({ title: entry.result === "started" ? `Started ${titleOf(auto)}` : "Couldn't start it", body: entry.error ?? "", level: entry.result === "started" ? "info" : "error", timeout: 4000 });
      this.call(["list"], cx);
    });
  }

  pill(t, id, label, onClick, { primary = false, danger = false, disabled = false, big = false } = {}) {
    return div().id(id).px(big ? 12 : 10).h(big ? 30 : 26).flex().items_center().rounded(6).text_size(12)
      .when(primary, (el) => el.bg(t.solid).text_color(t.solid_foreground))
      .when(!primary, (el) => el.bg(t.raised).text_color(danger ? t.blocked : t.muted))
      .when(disabled, (el) => el.opacity(0.5))
      .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click((_e, cx) => onClick(cx)))
      .child(label);
  }

  row(t, auto, pausedAll) {
    const last = lastRun(auto);
    const paused = pausedAll || auto.paused;
    const running = this.busy === `run-${auto.id}`;
    const deleting = this.confirm === auto.id;
    return v_flex().id(`auto-${auto.id}`).px(12).py(8).gap(3).rounded(7).hover((s) => s.bg(t.hover))
      .child(h_flex().gap(10).items_center()
        .child(div().flex_1().min_w(0).truncate().text_color(paused ? t.muted : t.foreground).child(titleOf(auto)))
        .child(div().flex_none().text_size(12).text_color(t.muted).child(describe(auto.schedule))))
      .child(h_flex().gap(10).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(11)
          .text_color(auto.schedule_error ? t.blocked : t.dim)
          .child([this.project ? null : this.projectName(auto.project), nextText(auto, pausedAll), last?.tone === "dim" ? last.text : null].filter(Boolean).join(" · ")))
        .child(h_flex().flex_none().gap(4)
          .child(this.pill(t, `run-${auto.id}`, running ? "Starting…" : "Run now", (cx) => this.runNow(auto, cx), { disabled: Boolean(this.busy) }))
          .child(this.pill(t, `pause-${auto.id}`, auto.paused ? "Resume" : "Pause", (cx) => this.call([auto.paused ? "resume" : "pause", auto.id], cx)))
          .child(this.pill(t, `edit-${auto.id}`, "Edit", (cx) => this.openForm(auto, cx)))
          .child(this.pill(t, `delete-${auto.id}`, deleting ? "Delete?" : "Delete", (cx) => {
            if (!deleting) { this.confirm = auto.id; cx.notify(); return; }
            this.confirm = null;
            this.call(["delete", auto.id], cx);
          }, { danger: deleting }))))
      .when(last?.tone === "error", (el) => el.child(div().text_size(11).text_color(t.blocked).child(last.text)));
  }

  renderList(t) {
    const all = this.data?.automations ?? [];
    const list = this.project ? all.filter((a) => a.project === this.project) : all;
    const pausedAll = Boolean(this.data?.paused);
    return v_flex().flex_1().min_h(0).gap(8)
      .child(v_flex().id("auto-list").flex_1().min_h(0).overflow_y_scrollbar()
        .when(this.data === null && !this.error, (el) => el.child(div().px(12).py(8).text_color(t.dim).child("Loading…")))
        .when(this.data !== null && list.length === 0, (el) => el.child(div().px(12).py(8).text_size(12).text_color(t.muted)
          .child("No automations yet. Each one starts Claude Code on a schedule in a fresh worktree. A run with nothing to do closes itself; one that changes something opens a pull request.")))
        .children(list.map((a) => this.row(t, a, pausedAll))))
      .when(Boolean(this.error), (el) => el.child(div().px(12).text_size(11).text_color(t.blocked).child(this.error)))
      .child(h_flex().px(12).gap(8).items_center()
        .child(div().flex_1().text_size(11).text_color(pausedAll ? t.working : t.dim)
          .child(pausedAll ? "All automations are paused." : "Runs on this computer, with the window open or not."))
        .child(this.pill(t, "auto-pause-all", pausedAll ? "Resume all" : "Pause all", (cx) => this.call([pausedAll ? "resume" : "pause", "all"], cx)))
        .child(this.pill(t, "auto-new", "New automation", (cx) => this.openForm(null, cx), { primary: true, disabled: this.projects().length === 0 })));
  }

  renderForm(t) {
    const f = this.form;
    const input = (state) => Input.new(state).h(32).px(10).items_center().rounded(6).border(1)
      .border_color(t.border).bg(t.background).text_color(t.foreground);
    const label = (text) => div().w(64).flex_none().text_size(12).text_color(t.muted).child(text);
    const row = (name, child) => h_flex().gap(10).items_start().child(label(name).pt(7)).child(div().flex_1().min_w(0).child(child));
    const chip = (id, text, active, onClick) => div().id(id).px(6).rounded(4).text_size(11)
      .text_color(active ? t.foreground : t.dim).when(active, (el) => el.bg(t.selected))
      .cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClick(cx)).child(text);
    const schedule = f.schedule.value();
    const words = describe(schedule);
    return v_flex().flex_1().min_h(0).gap(10)
      .when(!this.project, (el) => el.child(row("Project", h_flex().flex_wrap().gap(4).pt(6)
        .children(this.projects().map((x) => chip(`af-project-${x.id}`, x.name, f.project === x.id, (cx) => { f.project = x.id; f.error = ""; cx.notify(); }))))))
      .child(row("Name", input(f.name)))
      .child(row("Schedule", v_flex().gap(5)
        .child(input(f.schedule))
        .child(h_flex().gap(4).items_center()
          .children(PRESETS.map((p, i) => chip(`af-preset-${i}`, p.label, schedule.trim() === p.schedule, (cx) => { f.schedule.set_value(p.schedule); f.error = ""; cx.notify(); })))
          .child(div().flex_1())
          .when(words !== schedule && !PRESETS.some((p) => p.schedule === schedule.trim()), (el) => el.child(div().text_size(11).text_color(t.dim).child(words))))))
      .child(row("Prompt", Textarea.new(f.prompt).px(10).py(6).rounded(6).border(1).border_color(t.border).bg(t.background).text_color(t.foreground)))
      .child(h_flex().gap(10).child(div().w(64).flex_none())
        .child(div().flex_1().min_w(0).text_size(11).text_color(f.error ? t.blocked : t.dim)
          .child(f.error || "Each run gets a new branch from the default branch. The agent opens a pull request and never merges.")))
      .child(div().flex_1())
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1())
        .child(this.pill(t, "af-cancel", "Cancel", (cx) => this.closeForm(cx), { big: true }))
        .child(this.pill(t, "af-save", this.busy === "save" ? "Saving…" : f.id ? "Save" : "Create", (cx) => this.save(cx), { primary: true, big: true })));
  }

  render() {
    const t = theme();
    const p = props() ?? {};
    const title = this.form ? (this.form.id ? "Edit automation" : "New automation") : "Automations";
    return v_flex().id("automations").track_focus(this.handle).size_full().p(16).gap(12).bg(t.popover).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        if (this.form) this.closeForm(cx);
        else closeOverlay(p.overlay);
      })
      .child(h_flex().gap(8).items_center()
        .child(div().text_size(15).font_semibold().text_color(t.foreground).child(title))
        .when(Boolean(this.project), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(this.projectName(this.project))))
        .when(!this.project, (el) => el.child(div().flex_1()))
        .child(div().id("auto-close").text_size(12).text_color(t.muted).cursor_pointer().on_click(() => closeOverlay(p.overlay)).child("Close")))
      .child(div().h(1).flex_none().bg(t.border))
      .child(this.form ? this.renderForm(t) : this.renderList(t));
  }
}
