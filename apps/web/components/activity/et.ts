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
