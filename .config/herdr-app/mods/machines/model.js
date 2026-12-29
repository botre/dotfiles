// What the machines footer shows and offers, apart from drawing.

// This computer first, then each added machine by name. `layouts` is
// machines() (null names this computer), `added` is `hc machine ls --json`'s list.
export function machineRows(layouts, added) {
  const layoutOf = new Map((layouts ?? []).map((m) => [m.name ?? null, m.layout]));
  const rows = [{ name: null, label: "This computer", target: null, status: "ready" }];
  for (const m of [...(added ?? [])].sort((a, b) => String(a.name).localeCompare(String(b.name)))) {
    rows.push({ name: m.name, label: m.name, target: m.target ?? null, version: m.version ?? null, status: machineStatus(layoutOf.get(m.name), m.state) });
  }
  return rows;
}

// ready, login (it asks for a password or code), connecting or unreachable.
export function machineStatus(layout, state) {
  if (layout === "ready") return "ready";
  if (state === "needs_login" || state === "login_needed") return "login";
  if (layout === "loading") return "connecting";
  return "unreachable";
}

export const STATUS_WORD = { ready: "", login: "Needs login", connecting: "Connecting", unreachable: "Unreachable" };

// A machine's menu. This computer has none.
export function machineMenu(row) {
  if (row.name === null) return [];
  const items = [];
  if (row.status === "login") items.push({ id: "login", icon: "log-in", label: "Log in…", enabled: true });
  items.push({ id: "update", icon: "refresh", label: "Update herdr-core", enabled: row.status === "ready" });
  items.push({ divider: true });
  items.push({ id: "rename", icon: "square-pen", label: "Rename…", enabled: true });
  items.push({ id: "forget", icon: "x", label: "Forget…", enabled: true, danger: true });
  return items;
}

// Footer layout: padding, the Machines heading, a row per machine and Add
// machine, a divider, then Settings, with a 1px gap between items.
export const FOOTER = Object.freeze({ padTop: 4, padBottom: 8, row: 28, gap: 1, heading: 26, border: 1, divider: 9 });

export function footerHeight(count, collapsed = false) {
  const rows = count + 2;
  return FOOTER.border + FOOTER.padTop + FOOTER.padBottom + rows * FOOTER.row + FOOTER.divider + rows * FOOTER.gap + (collapsed ? 0 : FOOTER.heading + FOOTER.gap);
}

// The popup's height for these items, as the agents list sizes its menus:
// 5 padding, 31 per row, 9 per divider, 2 between items, and the 1px border on each side.
// At a fractional zoom each row and gap rounds to whole pixels, so a long menu
// needs a little room to spare: 1px for every three items.
export function menuHeight(items) {
  return 5 * 2 + items.reduce((h, it) => h + (it.divider ? 9 : 31), 0) + 2 * Math.max(0, items.length - 1) + 2 + Math.ceil(items.length / 3);
}

// The built-in confirm dialog's height for its text: 18px padding above and below,
// the title, the detail and the 32px buttons with 12px between, and the 1px border.
// It doesn't size itself, so a fixed height cut a second line of detail in half.
// Lines are counted by wrapping words at a width per character a little wider than
// the font's (about 5.7px at 13px), so an estimate errs toward room to spare.
const CONFIRM = Object.freeze({ pad: 18, gap: 12, buttons: 32, border: 1, title: 24, line: 20, esc: 34, slack: 6 });
// How many lines text takes when its words wrap at perLine characters. A word
// longer than a line takes several.
export function wrappedLines(text, perLine) {
  let lines = 0, used = perLine;
  for (const word of String(text ?? "").split(/\s+/).filter(Boolean)) {
    if (used + 1 + word.length <= perLine) { used += 1 + word.length; continue; }
    lines += Math.ceil(word.length / perLine);
    used = word.length % perLine || perLine;
  }
  return Math.max(1, lines);
}
export function confirmHeight(title, detail, width) {
  const inner = width - 2 * CONFIRM.pad - 2 * CONFIRM.border;
  const titleLines = wrappedLines(title, Math.max(1, Math.floor((inner - CONFIRM.esc) / 8.5)));
  const detailLines = detail ? wrappedLines(detail, Math.max(1, Math.floor(inner / 6.4))) : 0;
  return 2 * CONFIRM.pad + titleLines * CONFIRM.title + (detailLines ? CONFIRM.gap + detailLines * CONFIRM.line : 0)
    + CONFIRM.gap + CONFIRM.buttons + 2 * CONFIRM.border + CONFIRM.slack;
}

// --- Load ------------------------------------------------------------------

// One small script per machine, no installs: CPU over a quarter second from
// /proc/stat on Linux or top on macOS, memory in use, the root disk and the busiest
// process. It prints key=value lines.
export const LOAD_SCRIPT = String.raw`
if [ "$(uname)" = Darwin ]; then
  top -l 1 -n 0 -s 0 | awk '/CPU usage/ { gsub("%", "", $7); print "cpu=" int(100 - $7) }'
  ps_=$(sysctl -n hw.pagesize); total=$(sysctl -n hw.memsize)
  vm_stat | awk -v ps="$ps_" -v t="$total" '/Pages active/ { a = $3 } /Pages wired/ { w = $4 } /occupied by compressor/ { c = $5 } END { print "mem=" int((a + w + c) * ps * 100 / t) }'
  ps -Arco pcpu,comm | sed -n 2p | awk '{ p = $1; $1 = ""; sub(/^ /, ""); print "top=" $0 "\t" p }'
else
  read -r _ u n s i w x y z _ < /proc/stat; t1=$((u + n + s + i + w + x + y + z)); i1=$((i + w))
  sleep 0.25
  read -r _ u n s i w x y z _ < /proc/stat; t2=$((u + n + s + i + w + x + y + z)); i2=$((i + w))
  [ "$t2" -gt "$t1" ] && echo "cpu=$(( 100 * ((t2 - t1) - (i2 - i1)) / (t2 - t1) ))"
  awk '/^MemTotal/ { t = $2 } /^MemAvailable/ { a = $2 } END { if (t) print "mem=" int((t - a) * 100 / t) }' /proc/meminfo
  ps -eo pcpu,comm --sort=-pcpu | sed -n 2p | awk '{ p = $1; $1 = ""; sub(/^ /, ""); print "top=" $0 "\t" p }'
fi
df -P / | awk 'NR == 2 { gsub("%", "", $5); print "disk=" $5 }'
`;

// { cpu, mem, disk, top: { name, cpu } }, leaving out what the script didn't print.
export function parseLoad(stdout) {
  const out = {};
  for (const line of String(stdout ?? "").split("\n")) {
    const at = line.indexOf("=");
    if (at < 0) continue;
    const key = line.slice(0, at), value = line.slice(at + 1).trim();
    if (key === "top") {
      const [name, cpu] = value.split("\t");
      if (name) out.top = { name, cpu: Number.parseFloat(cpu) || 0 };
    } else if (["cpu", "mem", "disk"].includes(key) && /^\d+$/.test(value)) out[key] = Math.min(100, Number(value));
  }
  return out;
}

// Above this a number turns orange.
export const HIGH = 85;
// The disk joins the row only when nearly full, so the machine's name keeps its room.
export const DISK_FULL = 95;

// "CPU 12% · RAM 41%", for the footer row and the Move to machine picker.
export function loadHint(load) {
  if (!load || load.cpu === undefined && load.mem === undefined) return "";
  return [load.cpu !== undefined && `CPU ${load.cpu}%`, load.mem !== undefined && `RAM ${load.mem}%`].filter(Boolean).join(" · ");
}

// The row's tooltip: every number, then the busiest process.
export function loadTip(label, load) {
  const parts = [load.cpu !== undefined && `CPU ${load.cpu}%`, load.mem !== undefined && `RAM ${load.mem}%`, load.disk !== undefined && `Disk ${load.disk}%`].filter(Boolean);
  const top = load.top ? ` · Busiest: ${load.top.name} (${Math.round(load.top.cpu)}% CPU)` : "";
  return `${label}: ${parts.join(" · ")}${top}`;
}
