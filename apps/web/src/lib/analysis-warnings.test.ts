import { describe, expect, it } from "vitest";
import { getActionableAnalysisWarnings, isActionableAnalysisWarning } from "./analysis-warnings";

describe("analysis warning filtering", () => {
  it("filters generic Transfermarkt methodology caveats from actionable warnings", () => {
    expect(
      getActionableAnalysisWarnings([
        "Data verified only for listed players on Transfermarkt.",
        "Some fields may be incomplete or season-specific.",
        "Only Elche Fort data verified on Transfermarkt 25/26 season."
      ])
    ).toEqual([]);
  });

  it("filters internal OpenAI enrichment chatter and soft informational caveats", () => {
    expect(
      getActionableAnalysisWarnings([
        "OpenAI team-context enrichment stopped before a final answer because max_output_tokens was reached.",
        "OpenAI team-context enrichment returned invalid JSON.",
        "Current-season per-match xG data for Barcelona and Atletico Madrid could not be retrieved from trusted sources in this session.",
        "Injury/suspension news dated Apr 6-7, 2026; latest official club/press updates should be checked 24-48 hours pre-match.",
        "Absences limited to reliable reports; some details may be provisional pending final squad announcement.",
        "Form and stakes context based on late-May 2026 previews and previews/articles; restDay calculations rely on last competitive matches (Bournemouth: May 3, 2026; City: May 16, 2026)."
      ])
    ).toEqual([]);
  });

  it("preserves genuine degradation warnings", () => {
    expect(
      getActionableAnalysisWarnings([
        "Using derived odds prior because no live odds source was confirmed; market blend is degraded."
      ])
    ).toEqual([
      "Using derived odds prior because no live odds source was confirmed; market blend is degraded."
    ]);
    expect(isActionableAnalysisWarning("One bookmaker adapter timed out.")).toBe(true);
  });
});
