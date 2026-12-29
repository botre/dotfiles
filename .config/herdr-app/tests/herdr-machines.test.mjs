import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { spawnSync } from "node:child_process";
import { builders, loadMods, namedTheme, plain } from "./mod-source.mjs";

const evaluate = loadMods(["machines/model.js"]);
const run = (expression, values) => plain(evaluate(`(${expression})`, values));

describe("machines", () => {
  it("lists this computer first, then each machine by name with its status", () => {
    const layouts = [{ name: null, layout: "ready" }, { name: "vps", layout: "ready" }, { name: "mini", layout: "unavailable" }];
    const added = [
      { name: "vps", target: "me@vps", state: "connected" },
      { name: "mini", target: "me@mini", state: "needs_login" },
      { name: "box", target: "box", state: "connected" },
    ];
    assert.deepEqual(run("machineRows(layouts, added).map((m) => [m.label, m.status])", { layouts, added }), [
      ["This computer", "ready"], ["box", "unreachable"], ["mini", "login"], ["vps", "ready"],
    ]);
    assert.equal(evaluate('machineStatus("loading", "connected")'), "connecting");
  });

  it("offers Log in only when a machine asks for it, and no menu for this computer", () => {
    const ids = (row) => run("machineMenu(row).map((it) => it.divider ? \"-\" : it.id)", { row });
    assert.deepEqual(ids({ name: null, status: "ready" }), []);
    assert.deepEqual(ids({ name: "mini", status: "login" }), ["login", "update", "-", "rename", "forget"]);
    assert.deepEqual(ids({ name: "vps", status: "ready" }), ["update", "-", "rename", "forget"]);
    assert.equal(evaluate('machineMenu({ name: "mini", status: "login" }).find((it) => it.id === "update").enabled'), false);
  });

  it("sizes the footer for its rows and the popup for its items", () => {
    // 2 machines and Add machine, a divider, Settings: 4 rows of 28, 4 gaps, the heading and its gap, padding and the border.
    assert.equal(evaluate("footerHeight(2)"), 1 + 4 + 8 + 4 * 28 + 9 + 4 + 26 + 1);
    assert.equal(evaluate("footerHeight(2, true)"), 1 + 4 + 8 + 4 * 28 + 9 + 4);
    assert.equal(evaluate('menuHeight([{ id: "a" }, { divider: true }, { id: "b" }])'), 10 + 31 + 9 + 31 + 4 + 2 + 1);
  });

  it("sizes the Forget dialog to its text, so the second line of detail isn't cut", () => {
    assert.equal(evaluate('wrappedLines("one two three", 7)'), 2);
    assert.equal(evaluate('wrappedLines("one two", 7)'), 1);
    assert.equal(evaluate('wrappedLines("abcdefghij x", 4)'), 3);
    assert.equal(evaluate('wrappedLines("", 10)'), 1);
    const detail = "Herdr stops reaching it. Its terminals keep running there, and you can add it again.";
    const two = evaluate("confirmHeight(title, detail, 380)", { title: "Forget bjorn-mac-mini?", detail });
    const one = evaluate("confirmHeight(title, detail, 380)", { title: "Forget box?", detail: "Short." });
    // Padding, title, gap, two lines, gap, buttons, border, slack: past the 150 that cut it.
    assert.equal(two, 18 * 2 + 24 + 12 + 2 * 20 + 12 + 32 + 2 + 6);
    assert.equal(two - one, 20);
    assert.ok(evaluate("confirmHeight(title, detail, 380)", { title: "Forget a-machine-with-a-very-long-name-indeed?", detail }) > two);
  });
});

describe("machines: footer", () => {
  const footer = (count, sidebar = 268) => {
    const added = Array.from({ length: count - 1 }, (_, i) => ({ name: `m${i}`, target: `m${i}`, state: "connected" }));
    const evaluate = loadMods(["machines/model.js", "machines/main.js"], {
      ...builders, theme: () => namedTheme, props: () => ({}), run: () => {}, updates: () => ({ app: { ready: false } }),
      layout: () => ({ id: "root", children: [{ id: "sidebar", size: { px: sidebar } }] }),
      machines: () => [{ name: null, layout: "ready" }, ...added.map((m) => ({ name: m.name, layout: "ready" }))],
      shared: () => added,
    });
    return evaluate("Object.create(Machines.prototype).render()").calls;
  };
  const value = (el, name) => el.findLast((c) => Array.isArray(c) && c[0] === name)?.[1];
  const kids = (el) => el.filter((c) => Array.isArray(c) && (c[0] === "child" || c[0] === "children"))
    .flatMap((c) => (c[0] === "child" ? [c[1]] : c[1])).filter((k) => Array.isArray(k) && k[0]?.kind);
  // The height an element draws at, with its margin: its own h() (padding inside it), else its
  // children stacked with its gap, plus padding and the top border.
  const height = (el) => {
    const inner = kids(el);
    const stacked = () => inner.reduce((sum, k) => sum + height(k), 0) + (value(el, "gap") ?? 0) * Math.max(0, inner.length - 1)
      + (value(el, "pt") ?? 0) + (value(el, "pb") ?? 0) + (value(el, "border_t") ?? 0);
    return (value(el, "h") ?? stacked()) + 2 * (value(el, "my") ?? 0);
  };

  it("runs the divider the sidebar's full width, with the rows around it inset", () => {
    const root = footer(2);
    assert.equal(value(root, "px"), undefined);
    const [machines, divider, settings] = kids(root);
    assert.equal(value(machines, "px"), 8);
    assert.equal(value(settings, "px"), 8);
    assert.ok(divider.some((c) => c[0] === "w_full"));
    assert.equal(value(kids(footer(2, 120))[1], "w"), 28);
  });

  it("asks the layout for the height it draws, open or collapsed", () => {
    for (const count of [1, 2, 4]) {
      assert.equal(height(footer(count)), evaluate("footerHeight(count)", { count }));
      assert.equal(height(footer(count, 120)), evaluate("footerHeight(count, true)", { count }));
    }
  });
});

describe("machines: load", () => {
  it("reads the script's lines, capped at 100, and the busiest process with spaces in its name", async () => {
    const m = await import("../mods/machines/model.js");
    assert.deepEqual(m.parseLoad("cpu=18\nmem=28\ntop=Isolated Web Co\t151\ndisk=91\n"), { cpu: 18, mem: 28, top: { name: "Isolated Web Co", cpu: 151 }, disk: 91 });
    assert.deepEqual(m.parseLoad("cpu=140\nmem=x\njunk\n"), { cpu: 100 });
    assert.deepEqual(m.parseLoad(""), {});
  });

  it("writes the short hint and the full tooltip", async () => {
    const m = await import("../mods/machines/model.js");
    assert.equal(m.loadHint({ cpu: 12, mem: 41, disk: 90 }), "CPU 12% · RAM 41%");
    assert.equal(m.loadHint({}), "");
    assert.equal(m.loadTip("mac", { cpu: 12, mem: 41, disk: 90, top: { name: "node", cpu: 45.6 } }), "mac: CPU 12% · RAM 41% · Disk 90% · Busiest: node (46% CPU)");
  });

  it("runs on this computer's shell and prints every key", () => {
    return import("../mods/machines/model.js").then((m) => {
      const r = spawnSync("sh", ["-c", m.LOAD_SCRIPT], { encoding: "utf8" });
      const load = m.parseLoad(r.stdout);
      for (const key of ["cpu", "mem", "disk"]) assert.ok(Number.isInteger(load[key]), `${key} in ${r.stdout}`);
      assert.ok(load.top?.name);
    });
  });
});
