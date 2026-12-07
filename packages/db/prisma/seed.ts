import { PrismaClient } from "@prisma/client";
import {
  demoTeamLineupAppearances,
  demoTeamSeasonMetrics,
  freeDataSource
} from "./free-data.js";

const prisma = new PrismaClient();
const demoProvider = "demo-local";
const demoAdmin = {
  email: "admin@demo.local",
  passwordHash: "$2a$12$LyxscXkrDj8EPga7R9XvlOPJEqBHx45n1vwEIWm/kpBmbxWHAFMDO"
} as const;

const demoMatches = [
  {
    id: "demo-local:premier-league-arsenal-liverpool",
    externalMatchId: "demo-match-001",
    date: new Date("2026-04-18T17:30:00.000Z"),
    league: "Premier League",
    leagueId: "39",
    country: "England",
    season: 2026,
    homeTeam: "Arsenal",
    homeTeamId: "arsenal",
    awayTeam: "Liverpool",
    awayTeamId: "liverpool",
    venue: "Emirates Stadium",
    venueCity: "London",
    venueCountry: "England",
    venueLatitude: 51.555,
    venueLongitude: -0.1086,
    referee: "Michael Oliver",
    weather: "Clear sky",
    weatherDetails: {
      summary: "Clear sky",
      temperatureC: 14,
      windSpeedMps: 3.4
    },
    status: "NS",
    stats: {
      homeGoals: 2,
      awayGoals: 1,
      homeCorners: 6,
      awayCorners: 5,
      homeCards: 2,
      awayCards: 3,
      homeShots: 14,
      awayShots: 11,
      possessionHome: 54
    },
    forms: [
      {
        teamId: "arsenal",
        teamName: "Arsenal",
        homeAwayFlag: "home" as const,
        last5Results: ["W", "W", "D", "W", "L"],
        avgGoalsScored: 2.0,
        avgGoalsConceded: 0.8,
        strengthRating: 0.8
      },
      {
        teamId: "liverpool",
        teamName: "Liverpool",
        homeAwayFlag: "away" as const,
        last5Results: ["W", "D", "W", "W", "D"],
        avgGoalsScored: 2.2,
        avgGoalsConceded: 0.9,
        strengthRating: 0.87
      }
    ]
  },
  {
    id: "demo-local:premier-league-man-city-newcastle",
    externalMatchId: "demo-match-002",
    date: new Date("2026-04-19T14:00:00.000Z"),
    league: "Premier League",
    leagueId: "39",
    country: "England",
    season: 2026,
    homeTeam: "Manchester City",
    homeTeamId: "man-city",
    awayTeam: "Newcastle United",
    awayTeamId: "newcastle",
    venue: "Etihad Stadium",
    venueCity: "Manchester",
    venueCountry: "England",
    venueLatitude: 53.4831,
    venueLongitude: -2.2004,
    referee: "Michael Oliver",
    weather: "Partly cloudy",
    weatherDetails: {
      summary: "Partly cloudy",
      temperatureC: 12,
      windSpeedMps: 4.1
    },
    status: "NS",
    stats: {
      homeGoals: 3,
      awayGoals: 1,
      homeCorners: 8,
      awayCorners: 4,
      homeCards: 1,
      awayCards: 2,
      homeShots: 17,
      awayShots: 9,
      possessionHome: 62
    },
    forms: [
      {
        teamId: "man-city",
        teamName: "Manchester City",
        homeAwayFlag: "home" as const,
        last5Results: ["W", "W", "W", "D", "W"],
        avgGoalsScored: 2.6,
        avgGoalsConceded: 0.7,
        strengthRating: 0.93
      },
      {
        teamId: "newcastle",
        teamName: "Newcastle United",
        homeAwayFlag: "away" as const,
        last5Results: ["D", "W", "L", "W", "D"],
        avgGoalsScored: 1.5,
        avgGoalsConceded: 1.2,
        strengthRating: 0.6
      }
    ]
  },
  {
    id: "demo-local:premier-league-tottenham-chelsea",
    externalMatchId: "demo-match-003",
    date: new Date("2026-04-20T19:00:00.000Z"),
    league: "Premier League",
    leagueId: "39",
    country: "England",
    season: 2026,
    homeTeam: "Tottenham Hotspur",
    homeTeamId: "tottenham",
    awayTeam: "Chelsea",
    awayTeamId: "chelsea",
    venue: "Tottenham Hotspur Stadium",
    venueCity: "London",
    venueCountry: "England",
    venueLatitude: 51.6043,
    venueLongitude: -0.0664,
    referee: "Anthony Taylor",
    weather: "Light rain",
    weatherDetails: {
      summary: "Light rain",
      temperatureC: 11,
      windSpeedMps: 5.2
    },
    status: "NS",
    stats: {
      homeGoals: 1,
      awayGoals: 1,
      homeCorners: 5,
      awayCorners: 6,
      homeCards: 3,
      awayCards: 2,
      homeShots: 12,
      awayShots: 13,
      possessionHome: 51
    },
    forms: [
      {
        teamId: "tottenham",
        teamName: "Tottenham Hotspur",
        homeAwayFlag: "home" as const,
        last5Results: ["W", "L", "W", "D", "W"],
        avgGoalsScored: 1.9,
        avgGoalsConceded: 1.1,
        strengthRating: 0.73
      },
      {
        teamId: "chelsea",
        teamName: "Chelsea",
        homeAwayFlag: "away" as const,
        last5Results: ["D", "W", "D", "L", "W"],
        avgGoalsScored: 1.4,
        avgGoalsConceded: 1.2,
        strengthRating: 0.53
      }
    ]
  }
] as const;

async function main() {
  const syncedAt = new Date();
  const targets = [
    { key: "1xbet", name: "1xBet", baseUrl: "https://1xbet.com" },
    { key: "bet365", name: "Bet365", baseUrl: "https://bet365.com" },
    { key: "williamhill", name: "William Hill", baseUrl: "https://williamhill.com" },
    { key: "betway", name: "Betway", baseUrl: "https://betway.com" },
    { key: "pinnacle", name: "Pinnacle", baseUrl: "https://pinnacle.com" }
  ];

  await prisma.user.upsert({
    where: { email: demoAdmin.email },
    update: {
      passwordHash: demoAdmin.passwordHash,
      role: "admin"
    },
    create: {
      email: demoAdmin.email,
      passwordHash: demoAdmin.passwordHash,
      role: "admin"
    }
  });

  for (const target of targets) {
    await prisma.scrapeTarget.upsert({
      where: { key: target.key },
      update: target,
      create: target
    });
  }

  await prisma.teamSeasonMetric.deleteMany({
    where: { source: freeDataSource }
  });
  await prisma.teamLineupAppearance.deleteMany({
    where: { source: freeDataSource }
  });

  await prisma.teamSeasonMetric.createMany({
    data: demoTeamSeasonMetrics.map((metric) => ({
      ...metric,
      syncedAt
    }))
  });

  await prisma.teamLineupAppearance.createMany({
    data: demoTeamLineupAppearances.map((appearance) => ({
      ...appearance,
      syncedAt
    }))
  });

  for (const match of demoMatches) {
    await prisma.match.upsert({
      where: { id: match.id },
      update: {
        date: match.date,
        league: match.league,
        leagueId: match.leagueId,
        country: match.country,
        season: match.season,
        homeTeam: match.homeTeam,
        homeTeamId: match.homeTeamId,
        awayTeam: match.awayTeam,
        awayTeamId: match.awayTeamId,
        venue: match.venue,
        venueCity: match.venueCity,
        venueCountry: match.venueCountry,
        venueLatitude: match.venueLatitude,
        venueLongitude: match.venueLongitude,
        referee: match.referee,
        weather: match.weather,
        weatherDetails: match.weatherDetails,
        weatherUpdatedAt: syncedAt,
        kickoffTimezone: "UTC",
        status: match.status
      },
      create: {
        id: match.id,
        date: match.date,
        league: match.league,
        leagueId: match.leagueId,
        country: match.country,
        season: match.season,
        homeTeam: match.homeTeam,
        homeTeamId: match.homeTeamId,
        awayTeam: match.awayTeam,
        awayTeamId: match.awayTeamId,
        venue: match.venue,
        venueCity: match.venueCity,
        venueCountry: match.venueCountry,
        venueLatitude: match.venueLatitude,
        venueLongitude: match.venueLongitude,
        referee: match.referee,
        weather: match.weather,
        weatherDetails: match.weatherDetails,
        weatherUpdatedAt: syncedAt,
        kickoffTimezone: "UTC",
        status: match.status
      }
    });

    await prisma.matchSource.upsert({
      where: {
        matchId_provider: {
          matchId: match.id,
          provider: demoProvider
        }
      },
      update: {
        externalMatchId: match.externalMatchId,
        dataState: "fresh",
        isPrimary: true,
        lastSyncedAt: syncedAt,
        weatherSyncedAt: syncedAt,
        formSyncedAt: syncedAt,
        sourcePayload: {
          provider: demoProvider,
          kickoffTimezone: "UTC",
          seeded: true,
          fixture: {
            id: match.externalMatchId,
            venue: match.venue,
            city: match.venueCity
          }
        }
      },
      create: {
        matchId: match.id,
        provider: demoProvider,
        externalMatchId: match.externalMatchId,
        dataState: "fresh",
        isPrimary: true,
        lastSyncedAt: syncedAt,
        weatherSyncedAt: syncedAt,
        formSyncedAt: syncedAt,
        sourcePayload: {
          provider: demoProvider,
          kickoffTimezone: "UTC",
          seeded: true,
          fixture: {
            id: match.externalMatchId,
            venue: match.venue,
            city: match.venueCity
          }
        }
      }
    });

    await prisma.matchStat.upsert({
      where: { matchId: match.id },
      update: match.stats,
      create: {
        matchId: match.id,
        ...match.stats
      }
    });

    for (const form of match.forms) {
      await prisma.teamForm.upsert({
        where: {
          teamId_matchId_homeAwayFlag: {
            teamId: form.teamId,
            matchId: match.id,
            homeAwayFlag: form.homeAwayFlag
          }
        },
        update: {
          teamName: form.teamName,
          last5Results: form.last5Results,
          avgGoalsScored: form.avgGoalsScored,
          avgGoalsConceded: form.avgGoalsConceded,
          strengthRating: form.strengthRating,
          provider: demoProvider,
          dataState: "fresh",
          syncedAt
        },
        create: {
          teamId: form.teamId,
          teamName: form.teamName,
          matchId: match.id,
          last5Results: form.last5Results,
          avgGoalsScored: form.avgGoalsScored,
          avgGoalsConceded: form.avgGoalsConceded,
          homeAwayFlag: form.homeAwayFlag,
          strengthRating: form.strengthRating,
          provider: demoProvider,
          dataState: "fresh",
          syncedAt
        }
      });
    }
  }
}

main()
  .catch(async (error) => {
    console.error(error);
    await prisma.$disconnect();
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
