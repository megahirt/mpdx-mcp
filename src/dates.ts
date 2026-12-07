/** Calendar-day math on YYYY-MM-DD strings, in UTC. */
const DAY = 86_400_000;
const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
export const addDays = (d: string, n: number) => new Date(ms(d) + Math.round(n) * DAY).toISOString().slice(0, 10);
/** Whole days from a to b (positive when b is later). */
export const daysBetween = (a: string, b: string) => Math.round((ms(b) - ms(a)) / DAY);
export const isoDay = (d: Date) => d.toISOString().slice(0, 10);
export function addMonths(d: string, n: number): string {
  const x = new Date(ms(d));
  x.setUTCMonth(x.getUTCMonth() + n);
  return isoDay(x);
}
