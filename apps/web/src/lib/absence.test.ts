import { describe, expect, it } from "vitest";
import { buildAbsenceMeta, formatKeyPlayerTier, sortAbsencesForDisplay } from "./absence";

describe("absence helpers", () => {
  it("sorts absences by derived impact descending", () => {
    const absences = sortAbsencesForDisplay([
      {
        playerName: "Mykhaylo Mudryk",
        position: "Winger",
        status: "suspended",
        impactScore: 0.25,
        sourceImpactScore: 0.25,
        playerImportanceScore: 0.29,
        keyPlayerTier: "depth",
        note: "Unavailable."
      },
      {
        playerName: "Reece James",
        position: "FB",
        status: "out",
        impactScore: 0.63,
        sourceImpactScore: 0.2,
        playerImportanceScore: 0.63,
        keyPlayerTier: "important",
        note: "Unavailable."
      }
    ]);

    expect(absences.map((absence) => absence.playerName)).toEqual([
      "Reece James",
      "Mykhaylo Mudryk"
    ]);
  });

  it("builds UI meta from derived impact and key-player tier", () => {
    expect(
      buildAbsenceMeta({
        playerName: "Reece James",
        position: "FB",
        status: "out",
        impactScore: 0.63,
        sourceImpactScore: 0.2,
        playerImportanceScore: 0.63,
        keyPlayerTier: "important",
        starterProbability: 0.74,
        replacementQuality: 0.61,
        note: "Transfermarkt: muscle injury"
      })
    ).toBe("out / impact 0.63 / Important player / starter 0.74 / replacement 0.61 / Transfermarkt: muscle injury");
  });

  it("formats tier labels for absence badges", () => {
    expect(formatKeyPlayerTier("core")).toBe("Core player");
    expect(formatKeyPlayerTier(null)).toBeNull();
  });
});
