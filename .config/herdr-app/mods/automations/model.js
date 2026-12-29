// Words for the automations dialog: schedules, times and run results.

const DAY_NAMES = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
const SHORT_DAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const NUMBER_RE = /^\d+$/;
// Herdr's runtime has no locale data, so dates are spelled out here.
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Schedules a click fills in, for the common cases.
export const PRESETS = [
  { label: "Weekdays 8:30", schedule: "30 8 * * 1-5" },
  { label: "Daily 9:00", schedule: "0 9 * * *" },
  { label: "Mondays 9:00", schedule: "0 9 * * 1" },
  { label: "Hourly", schedule: "0 * * * *" },
];

const pad = (n) => String(n).padStart(2, "0");
const clock = (h, m) => `${pad(h)}:${pad(m)}`;

// "Weekdays at 08:30" for the plain shapes; anything else stays as written.
export function describe(schedule) {
  const parts = String(schedule ?? "").trim().split(/\s+/);
  if (parts.length !== 5) return schedule ?? "";
  const [minute, hour, day, month, weekday] = parts;
  if (day !== "*" || month !== "*") return schedule;
  if (NUMBER_RE.test(minute) && hour === "*" && weekday === "*") return minute === "0" ? "Every hour" : `Every hour at :${pad(minute)}`;
  if (!NUMBER_RE.test(minute) || !NUMBER_RE.test(hour)) return schedule;
  const at = clock(Number(hour), Number(minute));
  const w = weekday.toLowerCase();
  if (w === "*") return `Every day at ${at}`;
  if (w === "1-5" || w === "mon-fri") return `Weekdays at ${at}`;
  if (w === "0,6" || w === "6,0" || w === "sat,sun") return `Weekends at ${at}`;
  const n = NUMBER_RE.test(w) ? Number(w) % 7 : SHORT_DAYS[w];
  return n === undefined ? schedule : `${DAY_NAMES[n]} at ${at}`;
}

// "today 08:30", "tomorrow 08:30", "Fri 08:30" within a week, else "4 Jan 08:30".
export function when(seconds, now = Date.now()) {
  if (!seconds) return "";
  const d = new Date(seconds * 1000);
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(d) - start(new Date(now))) / 86400000);
  const at = clock(d.getHours(), d.getMinutes());
  if (days === 0) return `today ${at}`;
  if (days === 1) return `tomorrow ${at}`;
  if (days === -1) return `yesterday ${at}`;
  if (days > 1 && days < 7) return `${WEEKDAYS[d.getDay()]} ${at}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${at}`;
}

// The row's second line: the latest run, or the next one.
export function lastRun(auto, now = Date.now()) {
  const run = auto.runs?.[0];
  if (!run) return null;
  const at = when(run.at, now);
  if (run.result === "nothing") return { text: `Nothing to do, ${at}`, tone: "dim" };
  if (run.result === "error") return { text: `Failed ${at}: ${run.error ?? "unknown error"}`, tone: "error" };
  return { text: `Ran ${at}`, tone: "dim" };
}

// What the row says about when it runs next.
export function nextText(auto, paused, now = Date.now()) {
  if (auto.schedule_error) return auto.schedule_error;
  if (paused || auto.paused) return "Paused";
  return auto.next ? `Next ${when(auto.next, now)}` : "Never";
}

// The automation's title: its name, or its prompt's first line.
export const titleOf = (auto) => auto.name || String(auto.prompt ?? "").split("\n")[0];
