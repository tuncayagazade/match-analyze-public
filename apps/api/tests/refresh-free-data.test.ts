import { describe, expect, it, vi } from "vitest";
import { refreshLineupHistoryForTeam } from "../../../infra/scripts/refresh-free-data.ts";

describe("refreshLineupHistoryForTeam", () => {
  it("prefers API-Football lineup history and persists non-demo rows", async () => {
    const syncedAt = new Date("2026-04-10T18:00:00Z");
    const repository = {
      upsertTeamLineupSyncState: vi.fn().mockResolvedValue(undefined),
      replaceTeamLineupAppearances: vi.fn().mockResolvedValue(undefined),
      findLatestLineupSyncStates: vi.fn()
    };
    const apiFootball = {
      getCompetitionCoverage: vi.fn().mockResolvedValue({ lineups: true }),
      getRecentLineupHistory: vi.fn().mockResolvedValue([
        {
          teamId: "33",
          teamName: "FC Porto",
          matchId: "api-football:70001",
          matchDate: new Date("2026-04-06T19:15:00Z"),
          playerName: "Pepe",
          position: "D",
          started: true,
          minutesPlayed: 90,
          source: "api-football"
        }
      ])
    };
    const footballData = {
      getRecentLineupHistory: vi.fn().mockResolvedValue([])
    };

    const result = await refreshLineupHistoryForTeam({
      repository,
      apiFootball,
      footballData,
      team: {
        teamId: "33",
        teamName: "FC Porto",
        season: 2025,
        competitionCode: "P1"
      },
      season: 2025,
      syncedAt
    });

    expect(result).toEqual({
      provider: "api-football",
      rowCount: 1,
      reason: "success"
    });
    expect(apiFootball.getCompetitionCoverage).toHaveBeenCalledWith("94", 2025);
    expect(apiFootball.getRecentLineupHistory).toHaveBeenCalledWith("33", "FC Porto", 2025, 5);
    expect(footballData.getRecentLineupHistory).not.toHaveBeenCalled();
    expect(repository.upsertTeamLineupSyncState).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "api-football",
        teamName: "FC Porto",
        lastSuccessAt: syncedAt,
        lastRowCount: 1,
        metadata: expect.objectContaining({ reason: "success" })
      })
    );
    expect(repository.replaceTeamLineupAppearances).toHaveBeenCalledWith(
      expect.objectContaining({
        teamName: "FC Porto",
        source: "api-football",
        appearances: [
          expect.objectContaining({
            playerName: "Pepe",
            source: "api-football",
            syncedAt,
            metadata: expect.objectContaining({
              provider: "api-football",
              competitionCode: "P1"
            })
          })
        ]
      })
    );
  });

  it("records API-Football coverage gaps before falling back to football-data", async () => {
    const syncedAt = new Date("2026-04-10T18:00:00Z");
    const repository = {
      upsertTeamLineupSyncState: vi.fn().mockResolvedValue(undefined),
      replaceTeamLineupAppearances: vi.fn().mockResolvedValue(undefined),
      findLatestLineupSyncStates: vi.fn()
    };
    const apiFootball = {
      getCompetitionCoverage: vi.fn().mockResolvedValue({ lineups: false }),
      getRecentLineupHistory: vi.fn().mockResolvedValue([])
    };
    const footballData = {
      getRecentLineupHistory: vi.fn().mockResolvedValue([])
    };

    const result = await refreshLineupHistoryForTeam({
      repository,
      apiFootball,
      footballData,
      team: {
        teamId: "71",
        teamName: "Besiktas",
        season: 2025,
        competitionCode: "TSL"
      },
      season: 2025,
      syncedAt
    });

    expect(result).toEqual({
      provider: null,
      rowCount: 0,
      reason: "empty_response"
    });
    expect(apiFootball.getRecentLineupHistory).not.toHaveBeenCalled();
    expect(footballData.getRecentLineupHistory).toHaveBeenCalledWith("71", "Besiktas", 2025, 5);
    expect(repository.upsertTeamLineupSyncState).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        source: "api-football",
        teamName: "Besiktas",
        lastRowCount: 0,
        metadata: expect.objectContaining({ reason: "coverage_false" })
      })
    );
    expect(repository.upsertTeamLineupSyncState).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        source: "football-data",
        teamName: "Besiktas",
        lastRowCount: 0,
        metadata: expect.objectContaining({ reason: "empty_response" })
      })
    );
    expect(repository.replaceTeamLineupAppearances).not.toHaveBeenCalled();
  });
});
