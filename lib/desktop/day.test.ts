import { describe, expect, it } from "vitest";
import { parisDate, parisDayBounds } from "./day";

describe("journée parisienne", () => {
  it("hiver : UTC+1", () => {
    const { start, end } = parisDayBounds("2026-12-04");
    expect(start.toISOString()).toBe("2026-12-03T23:00:00.000Z");
    expect(end.toISOString()).toBe("2026-12-04T23:00:00.000Z");
  });
  it("été : UTC+2, et jour du changement d'heure", () => {
    expect(parisDayBounds("2026-07-01").start.toISOString()).toBe("2026-06-30T22:00:00.000Z");
    const { start, end } = parisDayBounds("2026-03-29");
    expect((end.getTime() - start.getTime()) / 3_600_000).toBe(23);
  });
  it("un instant tard le soir en UTC appartient au lendemain à Paris", () => {
    expect(parisDate(new Date("2026-12-04T23:30:00Z"))).toBe("2026-12-05");
  });
});
