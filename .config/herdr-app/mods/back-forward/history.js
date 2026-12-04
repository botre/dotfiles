// The history Back and Forward step through, without Herdr: main.js hands it what focused()
// says and which tabs can be shown, so it runs under `node` (tests/herdr-back-forward.test.mjs).
// Ported from PostHog's MIT-licensed back-forward mod, by way of Herdr Power Tools (LICENSE).
//
// A step is a tab you looked at: { space, tab, pane }. Switching tabs or spaces adds a step;
// focusing another pane only updates the current one, so a step comes back to the pane you
// left. The side panel isn't kept: the tab bar already puts back each project's own panel.
// `recent` is the distinct tabs visited, most recent first, for the right-click list.

export const MAX_STEPS = 100;
export const MAX_RECENT = 100;
// A step runs space.select, tab.select and pane.focus in turn, and a render can land between them.
export const ARRIVAL_WINDOW_MS = 1000;

export const sameTab = (a, b) => a.space === b.space && a.tab === b.tab;

/** An empty history. */
export function create() {
  return { steps: [], index: -1, recent: [], goingTo: null };
}

// Puts a tab first in the recent list. Returns whether the list changed.
function touch(h, f) {
  if (h.recent[0] && sameTab(h.recent[0], f)) return false;
  h.recent = [{ space: f.space, tab: f.tab }, ...h.recent.filter((r) => !sameTab(r, f))].slice(0, MAX_RECENT);
  return true;
}

/** Follows where the focus is now (`f`: focused()). Returns whether anything kept changed. */
export function follow(h, f, now) {
  if (!f?.space || !f.tab) return false;
  let changed = touch(h, f);
  if (h.goingTo !== null) {
    const target = h.steps[h.goingTo.index];
    if (target && sameTab(target, f)) {
      h.goingTo = null;
      h.index = h.steps.indexOf(target);
      if (f.pane) target.pane = f.pane;
      return true;
    }
    if (target && now - h.goingTo.at < ARRIVAL_WINDOW_MS) return changed;
    h.goingTo = null;
  }
  const current = h.steps[h.index];
  if (current && sameTab(current, f)) {
    // A missing pane (a layout terminal block has the focus) keeps the last one.
    if (f.pane && current.pane !== f.pane) { current.pane = f.pane; changed = true; }
    return changed;
  }
  h.steps = h.steps.slice(0, h.index + 1);
  h.steps.push({ space: f.space, tab: f.tab, pane: f.pane ?? null });
  if (h.steps.length > MAX_STEPS) h.steps.shift();
  h.index = h.steps.length - 1;
  return true;
}

// The nearest step in that direction whose tab can be shown now and isn't the one already
// shown. reachable: the ids of tabs that still exist and aren't parked or snoozed.
export function nextIndex(h, direction, reachable) {
  const from = h.goingTo?.index ?? h.index;
  const current = h.steps[from];
  for (let i = from + direction; i >= 0 && i < h.steps.length; i += direction) {
    const step = h.steps[i];
    if (reachable.has(step.tab) && !(current && sameTab(step, current))) return i;
  }
  return null;
}

/** Starts a step back (-1) or forward (1). Returns a copy of the destination, or null. The copy
 *  matters: renders between the selection commands may already update the step's pane. */
export function start(h, direction, reachable, now) {
  const i = nextIndex(h, direction, reachable);
  if (i === null) return null;
  h.goingTo = { index: i, at: now };
  return { ...h.steps[i] };
}

/** The recent tabs that can be shown now, most recent first, at most `limit`. */
export function recentTabs(h, reachable, limit = 20) {
  return h.recent.filter((r) => reachable.has(r.tab)).slice(0, limit);
}

/** What is kept between starts: the steps, where you are in them and the recent tabs. */
export function save(h) {
  return JSON.stringify({ version: 2, steps: h.steps, index: h.index, recent: h.recent });
}

const isId = (v) => typeof v === "string" && v.length > 0;

/** A saved history, or an empty one when the text is missing or not one. Steps whose tab is
 *  closed stay: a machine may be offline while Herdr starts, and stepping skips them anyway. */
export function load(text) {
  const h = create();
  let saved;
  try { saved = JSON.parse(text ?? "null"); } catch { return h; }
  if (saved?.version !== 2) return h;
  const raw = Array.isArray(saved.steps) ? saved.steps : [];
  const kept = [];
  let index = -1;
  raw.forEach((s, i) => {
    if (!isId(s?.space) || !isId(s.tab)) return;
    kept.push({ space: s.space, tab: s.tab, pane: isId(s.pane) ? s.pane : null });
    if (i <= saved.index) index = kept.length - 1;
  });
  const drop = Math.max(0, kept.length - MAX_STEPS);
  h.steps = kept.slice(drop);
  h.index = h.steps.length ? Math.max(0, index - drop) : -1;
  if (Array.isArray(saved.recent)) {
    for (const r of saved.recent) if (isId(r?.space) && isId(r.tab) && !h.recent.some((x) => sameTab(x, r))) h.recent.push({ space: r.space, tab: r.tab });
    h.recent = h.recent.slice(0, MAX_RECENT);
  }
  return h;
}
