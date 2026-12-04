/**
 * Bornes d'une journée de travail à Paris (l'équipe y est), en UTC. Une
 * journée « validée » se raisonne en jour civil parisien, pas en UTC.
 */
const TIME_ZONE = "Europe/Paris";

function tzOffsetMs(at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** `YYYY-MM-DD` → [début, fin[ de ce jour à Paris. */
export function parisDayBounds(date: string): { start: Date; end: Date } {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const naive = Date.UTC(y, m - 1, d);
  const start = new Date(naive - tzOffsetMs(new Date(naive)));
  const nextNaive = Date.UTC(y, m - 1, d + 1);
  const end = new Date(nextNaive - tzOffsetMs(new Date(nextNaive)));
  return { start, end };
}

/** Le jour parisien (`YYYY-MM-DD`) d'un instant. */
export function parisDate(at: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(at);
}

export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
