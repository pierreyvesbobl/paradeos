import { describe, expect, it } from "vitest";
import { absorbClaudeBlocks, type DesktopBlockSegment, mergeDesktopSegments } from "./blocks";

const at = (h: number, min = 0) => new Date(Date.UTC(2026, 11, 4, h, min));
let n = 0;
function s(
  from: [number, number],
  to: [number, number],
  projectId: string | null,
  extra: Partial<DesktopBlockSegment> = {},
): DesktopBlockSegment {
  n++;
  return {
    id: `s${n}`,
    projectId,
    matchStatus: projectId ? "suggested" : "unmatched",
    startedAt: at(...from),
    endedAt: at(...to),
    appName: "Cursor",
    urlHost: null,
    matchReasons: projectId ? ["dépôt ouvert dans l'éditeur"] : [],
    ...extra,
  };
}
const names = new Map([
  ["a", "Autoradio"],
  ["b", "Thermigo"],
]);

describe("blocs de l'app Mac", () => {
  it("fusionne les segments consécutifs d'un même projet", () => {
    const blocks = mergeDesktopSegments(
      [s([9, 0], [9, 20], "a"), s([9, 25], [9, 50], "a"), s([9, 50], [10, 30], "b")],
      names,
    );
    expect(blocks.map((b) => [b.projectName, b.minutes])).toEqual([
      ["Autoradio", 45],
      ["Thermigo", 40],
    ]);
  });

  it("absorbe une courte incursion entre deux morceaux d'un même projet", () => {
    const slack = s([9, 20], [9, 22], null, { appName: "Slack" });
    const blocks = mergeDesktopSegments(
      [s([9, 0], [9, 20], "a"), slack, s([9, 22], [9, 40], "a")],
      names,
    );
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.segmentIds).toContain(slack.id);
    expect(blocks[0]?.minutes).toBe(40);
    expect(blocks[0]?.apps[0]).toEqual({ label: "Cursor", minutes: 38 });
  });

  it("garde une vraie interruption et coupe au-delà du silence", () => {
    const blocks = mergeDesktopSegments(
      [
        s([9, 0], [9, 20], "a"),
        s([9, 20], [9, 35], null, { appName: "Mail" }),
        s([9, 35], [9, 50], "a"),
        s([11, 0], [11, 30], "a"),
      ],
      names,
    );
    expect(blocks.map((b) => b.status)).toEqual(["suggested", "toSort", "suggested", "suggested"]);
  });

  it("range un bloc Claude Code du même projet dans le bloc desktop", () => {
    const desktop = mergeDesktopSegments([s([9, 0], [10, 0], "a")], names);
    const claude = [
      { segmentIds: ["c1"], projectId: "a", startAt: at(9, 10), endAt: at(9, 40) },
      { segmentIds: ["c2"], projectId: "b", startAt: at(9, 10), endAt: at(9, 40) },
    ];
    const out = absorbClaudeBlocks(desktop, claude);
    expect(out.desktop[0]?.claudeSegmentIds).toEqual(["c1"]);
    expect(out.claude.map((c) => c.segmentIds)).toEqual([["c2"]]);
  });
});
