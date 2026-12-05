import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadMods, plain } from "./mod-source.mjs";

const evaluate = loadMods(["agent-pane/main.js"]);
const ink = (background) => plain(evaluate("programInk(theme, background)", { theme: { foreground: "#333333", background: "#eff1f5", border: "#ccd0da" }, background }));

describe("agent-pane: header", () => {
  it("writes in white on a dark program and in black on a light one", () => {
    const dark = ink("#1e1e2e");
    assert.equal(dark.foreground, "#ffffff");
    assert.equal(dark.working, "#ffffff");
    const light = ink("#f5f5dc");
    assert.equal(light.foreground, "#000000");
    // Softer shades sit between the background and the ink; the rest of the theme stays.
    assert.notEqual(dark.dim, dark.foreground);
    assert.equal(dark.border, "#ccd0da");
  });

  it("puts the branch after the folder when there is one", () => {
    assert.equal(evaluate('place("~/repo", "main")'), "~/repo · main");
    assert.equal(evaluate('place("~", null)'), "~");
  });
});
