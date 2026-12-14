import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { it } from "node:test";

// The text sizes and corner radii our mods may use; a circle is rounded_full().
const TEXT = new Set([11, 12, 12.8, 13, 15]);
const RADIUS = new Set([4, 6, 7, 8]);
// Close forks keep Herdr's own values, so its changes port cleanly.
const FORKS = new Set(["menu-org", "new-menu-org", "worktree-org"]);

it("keeps our mods on one scale of text sizes and radii", () => {
  const mods = new URL("../mods/", import.meta.url);
  const off = [];
  for (const path of readdirSync(mods, { recursive: true })) {
    if (!path.endsWith(".js") || FORKS.has(path.split("/")[0])) continue;
    for (const [call, name, value] of readFileSync(new URL(path, mods), "utf8").matchAll(/\.(text_size|rounded)\(([\d.]+)\)/g)) {
      if (!(name === "rounded" ? RADIUS : TEXT).has(Number(value))) off.push(`${path}: ${call}`);
    }
  }
  assert.deepEqual(off, []);
});
