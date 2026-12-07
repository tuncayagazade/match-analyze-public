import { describe, expect, it } from "vitest";
import {
  buildUpcomingDateOptions,
  defaultUpcomingLeague,
  getTodayDateValue,
  isPastUpcomingDateFilter,
  supportedUpcomingLeagueGroups,
  supportedUpcomingLeagues
} from "./home-page";

describe("home page upcoming date helpers", () => {
  it("builds the next seven date options from the current local day", () => {
    expect(buildUpcomingDateOptions(new Date(2026, 3, 2, 10, 15, 0, 0)).map((option) => option.value)).toEqual([
      "2026-04-02",
      "2026-04-03",
      "2026-04-04",
      "2026-04-05",
      "2026-04-06",
      "2026-04-07",
      "2026-04-08"
    ]);
  });

  it("normalizes the current day to an ISO date value", () => {
    expect(getTodayDateValue(new Date(2026, 3, 2, 23, 59, 59, 0))).toBe("2026-04-02");
  });

  it("detects stale explicit upcoming date filters after the day changes", () => {
    expect(isPastUpcomingDateFilter("2026-04-02", "2026-04-03")).toBe(true);
    expect(isPastUpcomingDateFilter("2026-04-03", "2026-04-03")).toBe(false);
    expect(isPastUpcomingDateFilter("", "2026-04-03")).toBe(false);
  });

  it("keeps Premier League as the default and includes the API-Football leagues in supported live filters", () => {
    expect(defaultUpcomingLeague).toBe("Premier League");
    expect(supportedUpcomingLeagues).toContain("UEFA Champions League");
    expect(supportedUpcomingLeagues).toContain("UEFA Europa League");
    expect(supportedUpcomingLeagues).toContain("Primeira Liga");
    expect(supportedUpcomingLeagues).toContain("Eredivisie");
    expect(supportedUpcomingLeagues).toContain("FIFA World Cup");
    expect(supportedUpcomingLeagueGroups).toEqual([
      {
        key: "domestic",
        label: "Domestic Leagues",
        eyebrow: "National circuits",
        description: "Weekend title pressure",
        leagues: [
          "Premier League",
          "La Liga",
          "Serie A",
          "Bundesliga",
          "Ligue 1",
          "Turkish League",
          "Primeira Liga",
          "Eredivisie"
        ]
      },
      {
        key: "european",
        label: "European Nights",
        eyebrow: "Continental stage",
        description: "Floodlights and knockout weight",
        leagues: ["UEFA Champions League", "UEFA Europa League"]
      },
      {
        key: "international",
        label: "International Stage",
        eyebrow: "Global finals",
        description: "Tournament pressure and neutral venues",
        leagues: ["FIFA World Cup"]
      }
    ]);
  });
});
