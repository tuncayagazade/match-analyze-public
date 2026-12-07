const freeDataSource = "free-local-mvp";

type TeamSeasonMetricSeed = {
  teamId: string;
  teamName: string;
  season: number;
  competition: string;
  competitionCode: string;
  xgFor: number;
  xgAgainst: number;
  sampleSize: number;
  source: string;
};

type TeamLineupAppearanceSeed = {
  teamId: string;
  teamName: string;
  matchId: string;
  matchDate: Date;
  playerName: string;
  position: string;
  started: boolean;
  minutesPlayed: number;
  source: string;
};

type PlayerHistorySeed = {
  playerName: string;
  position: string;
  started: boolean[];
  minutes: number[];
};

const recentMatchDates = [
  "2026-04-12T16:00:00.000Z",
  "2026-04-08T18:30:00.000Z",
  "2026-04-04T15:00:00.000Z",
  "2026-03-30T19:00:00.000Z",
  "2026-03-25T17:30:00.000Z"
].map((value) => new Date(value));

export const demoTeamSeasonMetrics: TeamSeasonMetricSeed[] = [
  metric("arsenal", "Arsenal", 2026, "Premier League", "PL", 1.92, 0.94, 18),
  metric("liverpool", "Liverpool", 2026, "Premier League", "PL", 2.05, 1.02, 18),
  metric("man-city", "Manchester City", 2026, "Premier League", "PL", 2.24, 0.88, 18),
  metric("newcastle", "Newcastle United", 2026, "Premier League", "PL", 1.48, 1.27, 18),
  metric("tottenham", "Tottenham Hotspur", 2026, "Premier League", "PL", 1.74, 1.31, 18),
  metric("chelsea", "Chelsea", 2026, "Premier League", "PL", 1.56, 1.21, 18),
  metric("bournemouth", "Bournemouth", 2026, "Premier League", "PL", 1.38, 1.42, 18)
];

export const demoTeamLineupAppearances: TeamLineupAppearanceSeed[] = [
  ...buildTeamLineupSeed("arsenal", "Arsenal", [
    player("David Raya", "GK", [true, true, true, true, true], [90, 90, 90, 90, 90]),
    player("William Saliba", "CB", [true, true, true, true, true], [90, 90, 90, 90, 90]),
    player("Gabriel Magalhaes", "CB", [true, true, true, true, true], [90, 90, 90, 90, 90]),
    player("Ben White", "FB", [true, true, true, true, false], [90, 84, 90, 90, 22]),
    player("Oleksandr Zinchenko", "FB", [true, false, true, false, true], [78, 24, 82, 18, 71]),
    player("Jurrien Timber", "FB", [false, true, false, true, false], [18, 86, 21, 90, 25]),
    player("Riccardo Calafiori", "FB", [true, true, false, true, true], [81, 90, 16, 78, 83]),
    player("Declan Rice", "DM", [true, true, true, true, true], [90, 90, 88, 90, 90]),
    player("Martin Odegaard", "AM", [true, true, true, true, true], [84, 90, 88, 81, 90]),
    player("Bukayo Saka", "Winger", [true, true, true, false, true], [86, 90, 88, 27, 90]),
    player("Gabriel Martinelli", "Winger", [true, false, true, true, true], [79, 31, 83, 77, 80]),
    player("Kai Havertz", "ST", [true, true, true, true, true], [90, 82, 90, 90, 84])
  ]),
  ...buildTeamLineupSeed("liverpool", "Liverpool", [
    player("Alisson Becker", "GK", [true, true, true, true, true], [90, 90, 90, 90, 90]),
    player("Virgil van Dijk", "CB", [true, true, true, true, true], [90, 90, 90, 90, 90]),
    player("Ibrahima Konate", "CB", [true, true, false, true, true], [90, 88, 0, 90, 85]),
    player("Joe Gomez", "CB", [false, false, true, false, false], [17, 22, 90, 26, 19]),
    player("Jarell Quansah", "CB", [false, false, true, false, true], [14, 18, 90, 22, 74]),
    player("Andrew Robertson", "FB", [true, true, true, false, true], [84, 90, 90, 21, 88]),
    player("Trent Alexander-Arnold", "FB", [true, true, false, true, true], [88, 86, 28, 90, 90]),
    player("Alexis Mac Allister", "CM", [true, true, true, true, true], [90, 90, 82, 90, 89]),
    player("Dominik Szoboszlai", "AM", [true, true, true, false, true], [82, 84, 78, 25, 86]),
    player("Curtis Jones", "CM", [false, true, true, false, true], [23, 72, 76, 18, 68]),
    player("Wataru Endo", "CM", [false, false, false, true, false], [18, 14, 20, 73, 16]),
    player("Mohamed Salah", "Winger", [true, true, true, true, true], [90, 90, 90, 90, 88]),
    player("Luis Diaz", "Winger", [true, true, false, true, true], [81, 90, 24, 84, 90]),
    player("Cody Gakpo", "ST", [true, false, true, true, true], [73, 28, 82, 77, 84])
  ]),
  ...buildTeamLineupSeed("man-city", "Manchester City", [
    player("Ederson", "GK", [true, true, true, true, true], [90, 90, 90, 90, 90]),
    player("Ruben Dias", "CB", [true, true, true, true, true], [90, 90, 90, 88, 90]),
    player("Josko Gvardiol", "FB", [true, true, true, true, true], [89, 90, 90, 90, 90]),
    player("Manuel Akanji", "CB", [true, true, false, true, true], [90, 84, 24, 90, 88]),
    player("Rodri", "DM", [true, true, true, true, true], [90, 90, 90, 90, 86]),
    player("Kevin De Bruyne", "AM", [true, false, true, true, true], [79, 22, 87, 84, 88]),
    player("Bernardo Silva", "CM", [true, true, true, true, true], [82, 90, 78, 81, 83]),
    player("Phil Foden", "Winger", [true, true, true, true, true], [88, 84, 90, 90, 86]),
    player("Erling Haaland", "ST", [true, true, true, true, true], [90, 90, 90, 82, 90]),
    player("Jeremy Doku", "Winger", [false, true, true, false, true], [28, 76, 79, 19, 71])
  ]),
  ...buildTeamLineupSeed("newcastle", "Newcastle United", [
    player("Nick Pope", "GK", [true, false, true, true, false], [90, 0, 90, 90, 0]),
    player("Martin Dubravka", "GK", [false, true, false, false, true], [90, 90, 0, 0, 90]),
    player("Fabian Schar", "CB", [true, true, true, true, true], [90, 90, 90, 90, 90]),
    player("Dan Burn", "CB", [true, true, true, true, true], [90, 84, 90, 90, 90]),
    player("Kieran Trippier", "FB", [true, true, false, true, true], [88, 90, 18, 90, 87]),
    player("Bruno Guimaraes", "CM", [true, true, true, true, true], [90, 90, 90, 90, 90]),
    player("Joelinton", "CM", [true, false, true, true, true], [82, 26, 85, 90, 80]),
    player("Anthony Gordon", "Winger", [true, true, true, true, true], [84, 90, 88, 85, 87]),
    player("Harvey Barnes", "Winger", [false, true, false, false, true], [29, 74, 18, 23, 79]),
    player("Alexander Isak", "ST", [true, true, true, true, true], [87, 90, 81, 90, 90])
  ]),
  ...buildTeamLineupSeed("tottenham", "Tottenham Hotspur", [
    player("Guglielmo Vicario", "GK", [true, true, true, true, true], [90, 90, 90, 90, 90]),
    player("Cristian Romero", "CB", [true, true, true, false, true], [90, 90, 88, 0, 90]),
    player("Micky van de Ven", "CB", [true, false, true, true, true], [90, 0, 90, 90, 90]),
    player("Radu Dragusin", "CB", [false, true, false, true, false], [18, 90, 21, 90, 17]),
    player("Pedro Porro", "FB", [true, true, true, true, true], [90, 90, 90, 86, 90]),
    player("Destiny Udogie", "FB", [true, true, false, true, true], [84, 90, 26, 88, 90]),
    player("Rodrigo Bentancur", "CM", [true, true, true, false, true], [74, 81, 76, 24, 82]),
    player("James Maddison", "AM", [true, true, true, true, true], [81, 86, 84, 79, 88]),
    player("Son Heung-min", "Winger", [true, true, true, true, true], [90, 90, 84, 90, 90]),
    player("Dejan Kulusevski", "Winger", [true, true, true, false, true], [83, 90, 88, 29, 86]),
    player("Dominic Solanke", "ST", [true, true, true, true, true], [88, 87, 90, 82, 90])
  ]),
  ...buildTeamLineupSeed("chelsea", "Chelsea", [
    player("Robert Sanchez", "GK", [true, true, true, true, true], [90, 90, 90, 90, 90]),
    player("Levi Colwill", "CB", [true, true, true, true, true], [90, 90, 90, 90, 90]),
    player("Axel Disasi", "CB", [true, true, false, true, true], [90, 84, 18, 90, 90]),
    player("Reece James", "FB", [true, false, true, false, true], [74, 0, 78, 0, 81]),
    player("Malo Gusto", "FB", [false, true, false, true, false], [23, 90, 21, 86, 25]),
    player("Marc Cucurella", "FB", [true, true, true, true, true], [90, 90, 90, 90, 90]),
    player("Moises Caicedo", "DM", [true, true, true, true, true], [90, 90, 90, 88, 90]),
    player("Enzo Fernandez", "CM", [true, true, true, true, true], [84, 90, 88, 90, 85]),
    player("Cole Palmer", "AM", [true, true, true, true, true], [90, 90, 90, 90, 90]),
    player("Nicolas Jackson", "ST", [true, true, true, false, true], [82, 88, 90, 26, 84]),
    player("Noni Madueke", "Winger", [true, false, true, true, true], [77, 31, 74, 80, 83])
  ]),
  ...buildTeamLineupSeed("bournemouth", "Bournemouth", [
    player("Neto", "GK", [true, true, true, true, true], [90, 90, 90, 90, 90]),
    player("Illia Zabarnyi", "CB", [true, true, true, true, true], [90, 90, 90, 90, 90]),
    player("Milos Kerkez", "FB", [true, true, true, true, true], [90, 88, 90, 90, 90]),
    player("Adam Smith", "FB", [true, true, false, true, true], [82, 90, 20, 84, 79]),
    player("Tyler Adams", "DM", [true, true, true, false, true], [75, 81, 90, 18, 78]),
    player("Justin Kluivert", "AM", [true, true, true, true, true], [81, 90, 84, 79, 88]),
    player("Antoine Semenyo", "Winger", [true, true, true, true, true], [86, 90, 90, 86, 90]),
    player("Evanilson", "ST", [true, false, true, true, true], [79, 24, 82, 84, 88]),
    player("Marcus Tavernier", "Winger", [false, true, true, false, true], [29, 77, 74, 18, 72])
  ])
];

export { freeDataSource };

function metric(
  teamId: string,
  teamName: string,
  season: number,
  competition: string,
  competitionCode: string,
  xgFor: number,
  xgAgainst: number,
  sampleSize: number
): TeamSeasonMetricSeed {
  return {
    teamId,
    teamName,
    season,
    competition,
    competitionCode,
    xgFor,
    xgAgainst,
    sampleSize,
    source: freeDataSource
  };
}

function player(
  playerName: string,
  position: string,
  started: boolean[],
  minutes: number[]
): PlayerHistorySeed {
  return { playerName, position, started, minutes };
}

function buildTeamLineupSeed(
  teamId: string,
  teamName: string,
  players: PlayerHistorySeed[]
): TeamLineupAppearanceSeed[] {
  const rows: TeamLineupAppearanceSeed[] = [];

  for (const [matchIndex, matchDate] of recentMatchDates.entries()) {
    const matchId = `${freeDataSource}:${teamId}:${matchIndex + 1}`;
    for (const playerSeed of players) {
      rows.push({
        teamId,
        teamName,
        matchId,
        matchDate,
        playerName: playerSeed.playerName,
        position: playerSeed.position,
        started: playerSeed.started[matchIndex] ?? false,
        minutesPlayed: playerSeed.minutes[matchIndex] ?? 0,
        source: freeDataSource
      });
    }
  }

  return rows;
}
