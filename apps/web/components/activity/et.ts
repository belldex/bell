/* US Eastern time (New York), so the page reads in market hours. Intl gives the same result on the server and in the browser. */
const TZ = "America/New_York";
const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", ...o });
const parts = (ms: number, o: Intl.DateTimeFormatOptions) => Object.fromEntries(f(o).formatToParts(ms).map((p) => [p.type, p.value]));

/** "12-21" in New York */
export const etDay = (iso: string | number) => {
  const p = parts(typeof iso === "string" ? Date.parse(iso) : iso, { month: "2-digit", day: "2-digit" });
  return `${p.month}-${p.day}`;
};
/** "12-21 15:59" in New York */
export const etStamp = (iso: string | number) => {
  const p = parts(typeof iso === "string" ? Date.parse(iso) : iso, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  return `${p.month}-${p.day} ${p.hour}:${p.minute}`;
};
/** "2026-12-21 15:59" in New York */
export const etFull = (iso: string | number) => {
  const p = parts(typeof iso === "string" ? Date.parse(iso) : iso, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
};

/** minutes since midnight in New York, and the weekday (0 = Sunday) */
export const etClock = (iso: string | number) => {
  const ms = typeof iso === "string" ? Date.parse(iso) : iso;
  const p = parts(ms, { hour: "2-digit", minute: "2-digit", weekday: "short" });
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday);
  return { min: Number(p.hour) * 60 + Number(p.minute), wd };
};
/** true while the US cash session is open (Mon to Fri, 09:30 to 16:00 ET) */
export const inSession = (iso: string | number) => {
  const { min, wd } = etClock(iso);
  return wd >= 1 && wd <= 5 && min >= 570 && min < 960;
};

/** "Mon", "Tue" ... in New York */
export const etWeekday = (iso: string | number) => etClockWd(iso);
function etClockWd(iso: string | number) {
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][etClock(iso).wd];
}
