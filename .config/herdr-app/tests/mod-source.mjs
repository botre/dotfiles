import { readFileSync } from "node:fs";
import vm from "node:vm";

// Herdr loads mods as ES modules; the tests run them as plain scripts in a vm context.
export function modSource(path) {
  return readFileSync(new URL(`../mods/${path}`, import.meta.url), "utf8")
    .replace(/^import .*;\n/gm, "")
    .replace(/^export (?:default )?/gm, "");
}

export function loadMods(paths, globals = {}) {
  // Herdr's window(), as on Linux, unless a test sets its own.
  const context = vm.createContext({ View: class {}, window: () => ({ platform: "linux" }), ...globals });
  for (const path of paths) vm.runInContext(modSource(path), context);
  return (expression, values = {}) => vm.runInContext(expression, Object.assign(context, values));
}

// A mod's main.js, with a fixed home folder unless `globals` sets one.
export const loadMod = (name, globals = {}) => loadMods([`${name}/main.js`], { home: () => "/home/test", ...globals });

// Values from the vm context, as plain data that deepEqual compares by content.
export const plain = (value) => JSON.parse(JSON.stringify(value));

// A localStorage stand-in backed by `store`.
export const memoryStorage = (store = {}) => ({ getItem: (key) => store[key] ?? null, setItem: (key, value) => { store[key] = value; } });

// An element that records its builder calls, with elements among the arguments as their
// own calls; `when` applies its callback.
export function element(kind) {
  const calls = [{ kind }];
  const unwrap = (x) => (Array.isArray(x) ? x.map(unwrap) : x?.calls ?? x);
  const proxy = new Proxy({}, { get: (_, name) => name === "calls" ? calls : (...args) => {
    if (name === "when") return args[0] ? args[1](proxy) : proxy;
    calls.push([name, ...args.map(unwrap)]);
    return proxy;
  } });
  return proxy;
}

// gpui-kit's and gpui-base's element builders, as recording elements.
export const builders = {
  div: () => element("div"), h_flex: () => element("h_flex"), v_flex: () => element("v_flex"),
  svg: (path) => element(`svg ${path}`), image: (path) => element(`image ${path}`),
};

// A theme whose every colour is its own name ("#dim"), so a test can tell them apart.
export const namedTheme = new Proxy({}, { get: (_, name) => `#${String(name)}` });
