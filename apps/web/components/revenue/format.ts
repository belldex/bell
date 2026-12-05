/** Two decimals, cut off and never rounded up, with thousands separators. */
export const amount = (full: string) => {
  const [whole, frac = ""] = full.split(".");
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${(frac + "00").slice(0, 2)}`;
};
/** Whole BELL, cut off, with thousands separators. */
export const wholeBell = (full: string) => full.split(".")[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
export const short = (v: string, a = 8, b = 6) => `${v.slice(0, a)}…${v.slice(-b)}`;
export const utc = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
