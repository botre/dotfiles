import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadMods, plain } from "./mod-source.mjs";

const evaluate = loadMods(["automations/model.js"]);
const run = (expression, values) => plain(evaluate(`(${expression})`, values));
// Noon on Tuesday 29 December 2026, local time.
const NOW = new Date(2026, 11, 29, 12, 0).getTime();
const at = (d, h, m) => new Date(2026, 11, d, h, m).getTime() / 1000;

describe("automations: words", () => {
  it("names the plain schedules and leaves the rest as written", () => {
    const cases = {
      "30 8 * * 1-5": "Weekdays at 08:30",
      "0 9 * * *": "Every day at 09:00",
      "0 9 * * mon": "Mondays at 09:00",
      "0 9 * * 0": "Sundays at 09:00",
      "0 10 * * 0,6": "Weekends at 10:00",
      "0 * * * *": "Every hour",
      "15 * * * *": "Every hour at :15",
      "*/15 * * * *": "*/15 * * * *",
      "0 9 1 * *": "0 9 1 * *",
      "nope": "nope",
    };
    for (const [schedule, words] of Object.entries(cases)) assert.equal(run("describe(s)", { s: schedule }), words, schedule);
  });

  it("says when in words close to now", () => {
    assert.equal(run("when(s, now)", { s: at(29, 8, 30), now: NOW }), "today 08:30");
    assert.equal(run("when(s, now)", { s: at(30, 8, 30), now: NOW }), "tomorrow 08:30");
    assert.equal(run("when(s, now)", { s: at(28, 8, 30), now: NOW }), "yesterday 08:30");
    assert.equal(run("when(s, now)", { s: at(31, 8, 30), now: NOW }), "Thu 08:30");
    assert.equal(run("when(s, now)", { s: new Date(2027, 0, 11, 9, 0).getTime() / 1000, now: NOW }), "11 Jan 09:00");
  });

  it("describes the latest run and the next one", () => {
    const auto = { next: at(30, 8, 30), runs: [{ at: at(29, 8, 30), result: "nothing" }] };
    assert.deepEqual(run("lastRun(a, now)", { a: auto, now: NOW }), { text: "Nothing to do, today 08:30", tone: "dim" });
    assert.deepEqual(run("lastRun(a, now)", { a: { runs: [{ at: at(29, 8, 30), result: "error", error: "No folder" }] }, now: NOW }),
      { text: "Failed today 08:30: No folder", tone: "error" });
    assert.equal(run("lastRun(a, now)", { a: { runs: [] }, now: NOW }), null);
    assert.equal(run("nextText(a, false, now)", { a: auto, now: NOW }), "Next tomorrow 08:30");
    assert.equal(run("nextText(a, true, now)", { a: auto, now: NOW }), "Paused");
    assert.equal(run("nextText(a, false, now)", { a: { schedule_error: "bad" }, now: NOW }), "bad");
  });

  it("titles an automation by its name, else its prompt's first line", () => {
    assert.equal(run("titleOf(a)", { a: { name: "Deps", prompt: "x" } }), "Deps");
    assert.equal(run("titleOf(a)", { a: { prompt: "Bump deps\nThen test" } }), "Bump deps");
  });
});
