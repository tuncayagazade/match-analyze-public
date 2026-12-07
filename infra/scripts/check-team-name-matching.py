r"""
Comprehensive test: ALL clubs from all 6 monitored leagues.
football-data.org names vs. The Odds API display names.
Run from the project root: .venv\Scripts\python.exe infra\scripts\check-team-name-matching.py
"""
import io
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "apps" / "scraper-service"))
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8")

from scraper_app.services.odds_api import team_name_tokens, team_name_similarity

THRESHOLD = 0.72

# Format: (football-data.org name, The Odds API display name, league)
# Format: (football-data.org name, The Odds API display name, league)
ALL_TEAMS = [
    # ── Premier League (PL) ─────────────────────────────────────────────────
    ("AFC Bournemouth",                    "Bournemouth",               "PL"),
    ("Arsenal FC",                         "Arsenal",                   "PL"),
    ("Aston Villa FC",                     "Aston Villa",               "PL"),
    ("Birmingham City FC",                 "Birmingham City",           "PL"),
    ("Blackburn Rovers FC",                "Blackburn Rovers",          "PL"),
    ("Blackpool FC",                       "Blackpool",                 "PL"),
    ("Bolton Wanderers FC",                "Bolton Wanderers",          "PL"),
    ("Brentford FC",                       "Brentford",                 "PL"),
    ("Brighton & Hove Albion FC",          "Brighton",                  "PL"),
    ("Burnley FC",                         "Burnley",                   "PL"),
    ("Cardiff City FC",                    "Cardiff City",              "PL"),
    ("Charlton Athletic FC",               "Charlton Athletic",         "PL"),
    ("Chelsea FC",                         "Chelsea",                   "PL"),
    ("Crystal Palace FC",                  "Crystal Palace",            "PL"),
    ("Derby County FC",                    "Derby County",              "PL"),
    ("Everton FC",                         "Everton",                   "PL"),
    ("Fulham FC",                          "Fulham",                    "PL"),
    ("Huddersfield Town AFC",              "Huddersfield Town",         "PL"),
    ("Hull City AFC",                      "Hull City",                 "PL"),
    ("Ipswich Town FC",                    "Ipswich Town",              "PL"),
    ("Leeds United FC",                    "Leeds United",              "PL"),
    ("Leicester City FC",                  "Leicester City",            "PL"),
    ("Liverpool FC",                       "Liverpool",                 "PL"),
    ("Luton Town FC",                      "Luton Town",                "PL"),
    ("Manchester City FC",                 "Manchester City",           "PL"),
    ("Manchester United FC",               "Manchester United",         "PL"),
    ("Middlesbrough FC",                   "Middlesbrough",             "PL"),
    ("Newcastle United FC",                "Newcastle United",          "PL"),
    ("Norwich City FC",                    "Norwich City",              "PL"),
    ("Nottingham Forest FC",               "Nottingham Forest",         "PL"),
    ("Portsmouth FC",                      "Portsmouth",                "PL"),
    ("Queens Park Rangers FC",             "Queens Park Rangers",       "PL"),
    ("Reading FC",                         "Reading",                   "PL"),
    ("Sheffield United FC",                "Sheffield United",          "PL"),
    ("Southampton FC",                     "Southampton",               "PL"),
    ("Stoke City FC",                      "Stoke City",                "PL"),
    ("Sunderland AFC",                     "Sunderland",                "PL"),
    ("Swansea City AFC",                   "Swansea City",              "PL"),
    ("Tottenham Hotspur FC",               "Tottenham Hotspur",         "PL"),
    ("Watford FC",                         "Watford",                   "PL"),
    ("West Bromwich Albion FC",            "West Brom",                 "PL"),
    ("West Ham United FC",                 "West Ham United",           "PL"),
    ("Wigan Athletic FC",                  "Wigan Athletic",            "PL"),
    ("Wolverhampton Wanderers FC",         "Wolverhampton Wanderers",   "PL"),

    # ── La Liga (PD) ────────────────────────────────────────────────────────
    ("Albacete Balompié",                  "Albacete",                  "PD"),
    ("Athletic Club",                      "Athletic Bilbao",           "PD"),
    ("CA Osasuna",                         "Osasuna",                   "PD"),
    ("Cádiz CF",                           "Cadiz",                     "PD"),
    ("CD Leganés",                         "Leganes",                   "PD"),
    ("CD Numancia",                        "Numancia",                  "PD"),
    ("CD Tenerife",                        "Tenerife",                  "PD"),
    ("Club Atlético de Madrid",            "Atletico Madrid",           "PD"),
    ("Córdoba CF",                         "Cordoba",                   "PD"),
    ("Deportivo Alavés",                   "Alaves",                    "PD"),
    ("Elche CF",                           "Elche",                     "PD"),
    ("FC Barcelona",                       "Barcelona",                 "PD"),
    ("Getafe CF",                          "Getafe",                    "PD"),
    ("Gimnàstic de Tarragona",             "Gimnastic Tarragona",       "PD"),
    ("Girona FC",                          "Girona",                    "PD"),
    ("Granada CF",                         "Granada",                   "PD"),
    ("Hércules CF",                        "Hercules",                  "PD"),
    ("Levante UD",                         "Levante",                   "PD"),
    ("Málaga CF",                          "Malaga",                    "PD"),
    ("Racing Santander",                   "Racing Santander",          "PD"),
    ("Rayo Vallecano de Madrid",           "Rayo Vallecano",            "PD"),
    ("RC Celta de Vigo",                   "Celta Vigo",                "PD"),
    ("RC Deportivo de La Coruña",          "Deportivo La Coruna",       "PD"),
    ("RCD Espanyol de Barcelona",          "Espanyol",                  "PD"),
    ("RCD Mallorca",                       "Mallorca",                  "PD"),
    ("Real Betis Balompié",                "Real Betis",                "PD"),
    ("Real Madrid CF",                     "Real Madrid",               "PD"),
    ("Real Murcia CF",                     "Real Murcia",               "PD"),
    ("Real Oviedo",                        "Real Oviedo",               "PD"),
    ("Real Sociedad de Fútbol",            "Real Sociedad",             "PD"),
    ("Real Sporting de Gijón",             "Sporting Gijon",            "PD"),
    ("Real Valladolid CF",                 "Valladolid",                "PD"),
    ("Real Zaragoza",                      "Real Zaragoza",             "PD"),
    ("Recreativo de Huelva",               "Recreativo Huelva",         "PD"),
    ("SD Eibar",                           "Eibar",                     "PD"),
    ("SD Huesca",                          "Huesca",                    "PD"),
    ("Sevilla FC",                         "Sevilla",                   "PD"),
    ("UD Almería",                         "Almeria",                   "PD"),
    ("UD Las Palmas",                      "Las Palmas",                "PD"),
    ("Valencia CF",                        "Valencia",                  "PD"),
    ("Villarreal CF",                      "Villarreal",                "PD"),
    ("Xerez CD",                           "Xerez",                     "PD"),

    # ── Serie A (SA) ────────────────────────────────────────────────────────
    ("AC Milan",                           "AC Milan",                  "SA"),
    ("ACR Messina",                        "Messina",                   "SA"),
    ("ACF Fiorentina",                     "Fiorentina",                "SA"),
    ("Ascoli Calcio 1898 FC",              "Ascoli",                    "SA"),
    ("AS Roma",                            "Roma",                      "SA"),
    ("Atalanta BC",                        "Atalanta",                  "SA"),
    ("Benevento Calcio",                   "Benevento",                 "SA"),
    ("Bologna FC 1909",                    "Bologna",                   "SA"),
    ("Cagliari Calcio",                    "Cagliari",                  "SA"),
    ("Calcio Catania",                     "Catania",                   "SA"),
    ("Carpi FC 1909",                      "Carpi",                     "SA"),
    ("Cesena FC",                          "Cesena",                    "SA"),
    ("Como 1907",                          "Como",                      "SA"),
    ("Empoli FC",                          "Empoli",                    "SA"),
    ("FC Crotone",                         "Crotone",                   "SA"),
    ("FC Internazionale Milano",           "Inter Milan",               "SA"),
    ("Frosinone Calcio",                   "Frosinone",                 "SA"),
    ("Genoa CFC",                          "Genoa",                     "SA"),
    ("Hellas Verona FC",                   "Hellas Verona",             "SA"),
    ("Juventus FC",                        "Juventus",                  "SA"),
    ("Lazio",                              "Lazio",                     "SA"),
    ("Livorno Calcio",                     "Livorno",                   "SA"),
    ("Monza",                              "Monza",                     "SA"),
    ("Novara Calcio",                      "Novara",                    "SA"),
    ("Parma Calcio 1913",                  "Parma",                     "SA"),
    ("Pescara Calcio",                     "Pescara",                   "SA"),
    ("Pisa SC",                            "Pisa",                      "SA"),
    ("Sampdoria",                          "Sampdoria",                 "SA"),
    ("Sassuolo Calcio",                    "Sassuolo",                  "SA"),
    ("Spezia Calcio",                      "Spezia",                    "SA"),
    ("SPAL",                               "SPAL",                      "SA"),
    ("SSC Bari",                           "Bari",                      "SA"),
    ("SSC Napoli",                         "Napoli",                    "SA"),
    ("Torino FC",                          "Torino",                    "SA"),
    ("UC Sampdoria",                       "Sampdoria",                 "SA"),
    ("Udinese Calcio",                     "Udinese",                   "SA"),
    ("US Cremonese",                       "Cremonese",                 "SA"),
    ("US Lecce",                           "Lecce",                     "SA"),
    ("US Palermo",                         "Palermo",                   "SA"),
    ("US Salernitana 1919",                "Salernitana",               "SA"),
    ("Venezia FC",                         "Venezia",                   "SA"),

    # ── Bundesliga (BL1) ────────────────────────────────────────────────────
    ("1. FC Heidenheim 1846",              "Heidenheim",                "BL1"),
    ("1. FC Kaiserslautern",               "Kaiserslautern",            "BL1"),
    ("1. FC Köln",                         "Cologne",                   "BL1"),
    ("1. FC Nürnberg",                     "Nurnberg",                  "BL1"),
    ("1. FC Union Berlin",                 "Union Berlin",              "BL1"),
    ("1. FSV Mainz 05",                    "Mainz",                     "BL1"),
    ("Alemannia Aachen",                   "Alemannia Aachen",          "BL1"),
    ("Arminia Bielefeld",                  "Arminia Bielefeld",         "BL1"),
    ("Bayer 04 Leverkusen",                "Bayer Leverkusen",          "BL1"),
    ("Borussia Dortmund",                  "Borussia Dortmund",         "BL1"),
    ("Borussia Mönchengladbach",           "Borussia Monchengladbach",  "BL1"),
    ("Energie Cottbus",                    "Energie Cottbus",           "BL1"),
    ("Eintracht Braunschweig",             "Eintracht Braunschweig",    "BL1"),
    ("Eintracht Frankfurt",                "Eintracht Frankfurt",       "BL1"),
    ("FC Augsburg",                        "Augsburg",                  "BL1"),
    ("FC Bayern München",                  "Bayern Munich",             "BL1"),
    ("FC Ingolstadt 04",                   "Ingolstadt",                "BL1"),
    ("FC Schalke 04",                      "Schalke 04",                "BL1"),
    ("FC St. Pauli 1910",                  "St. Pauli",                 "BL1"),
    ("Fortuna Düsseldorf",                 "Fortuna Dusseldorf",        "BL1"),
    ("Hamburger SV",                       "Hamburg",                   "BL1"),
    ("Hannover 96",                        "Hannover 96",               "BL1"),
    ("Hansa Rostock",                      "Hansa Rostock",             "BL1"),
    ("Hertha BSC",                         "Hertha Berlin",             "BL1"),
    ("Holstein Kiel",                      "Holstein Kiel",             "BL1"),
    ("Karlsruher SC",                      "Karlsruher SC",             "BL1"),
    ("RB Leipzig",                         "RB Leipzig",                "BL1"),
    ("SC Freiburg",                        "Freiburg",                  "BL1"),
    ("SC Paderborn 07",                    "Paderborn",                 "BL1"),
    ("SpVgg Greuther Fürth",               "Greuther Furth",            "BL1"),
    ("SV Darmstadt 98",                    "Darmstadt",                 "BL1"),
    ("SV Werder Bremen",                   "Werder Bremen",             "BL1"),
    ("TSG 1899 Hoffenheim",                "Hoffenheim",                "BL1"),
    ("VfB Stuttgart",                      "Stuttgart",                 "BL1"),
    ("VfL Bochum 1848",                    "Bochum",                    "BL1"),
    ("VfL Wolfsburg",                      "Wolfsburg",                 "BL1"),

    # ── Ligue 1 (FL1) ───────────────────────────────────────────────────────
    ("AC Ajaccio",                         "AC Ajaccio",                "FL1"),
    ("AC Arles-Avignon",                   "Arles-Avignon",             "FL1"),
    ("AJ Auxerre",                         "Auxerre",                   "FL1"),
    ("Amiens SC",                          "Amiens",                    "FL1"),
    ("Angers SCO",                         "Angers",                    "FL1"),
    ("AS Monaco FC",                       "Monaco",                    "FL1"),
    ("AS Nancy Lorraine",                  "Nancy",                     "FL1"),
    ("AS Saint-Étienne",                   "Saint-Etienne",             "FL1"),
    ("Clermont Foot 63",                   "Clermont Foot",             "FL1"),
    ("Dijon FCO",                          "Dijon",                     "FL1"),
    ("ES Troyes AC",                       "Troyes",                    "FL1"),
    ("FC Girondins de Bordeaux",           "Bordeaux",                  "FL1"),
    ("FC Lorient",                         "Lorient",                   "FL1"),
    ("FC Metz",                            "Metz",                      "FL1"),
    ("FC Nantes",                          "Nantes",                    "FL1"),
    ("FC Sochaux-Montbéliard",             "Sochaux",                   "FL1"),
    ("GFC Ajaccio",                        "Gazelec Ajaccio",           "FL1"),
    ("Grenoble Foot 38",                   "Grenoble",                  "FL1"),
    ("Havre AC",                           "Le Havre",                  "FL1"),
    ("LOSC Lille",                         "Lille",                     "FL1"),
    ("Montpellier HSC",                    "Montpellier",               "FL1"),
    ("Nîmes Olympique",                    "Nimes",                     "FL1"),
    ("OGC Nice",                           "Nice",                      "FL1"),
    ("Olympique Lyonnais",                 "Lyon",                      "FL1"),
    ("Olympique de Marseille",             "Marseille",                 "FL1"),
    ("Paris FC",                           "Paris FC",                  "FL1"),
    ("Paris Saint-Germain FC",             "Paris Saint Germain",       "FL1"),
    ("RC Lens",                            "Lens",                      "FL1"),
    ("RC Strasbourg Alsace",               "Strasbourg",                "FL1"),
    ("SC Bastia",                          "Bastia",                    "FL1"),
    ("SM Caen",                            "Caen",                      "FL1"),
    ("Stade Brestois 29",                  "Brest",                     "FL1"),
    ("Stade Rennais FC",                   "Rennes",                    "FL1"),
    ("Stade de Reims",                     "Reims",                     "FL1"),
    ("Toulouse FC",                        "Toulouse",                  "FL1"),
    ("US Boulogne",                        "Boulogne",                  "FL1"),
    ("Valenciennes FC",                    "Valenciennes",              "FL1"),

    # ── Süper Lig (TSL) ─────────────────────────────────────────────────────
    ("Adana Demirspor",                    "Adana Demirspor",           "TSL"),
    ("Adanaspor",                          "Adanaspor",                 "TSL"),
    ("Alanyaspor",                         "Alanyaspor",                "TSL"),
    ("Antalyaspor",                        "Antalyaspor",               "TSL"),
    ("Başakşehir FK",                      "Istanbul Basaksehir",       "TSL"),
    ("Beşiktaş JK",                        "Besiktas",                  "TSL"),
    ("BB Erzurumspor",                     "BB Erzurumspor",            "TSL"),
    ("Bodrum FK",                          "Bodrum FK",                 "TSL"),
    ("Bursaspor",                          "Bursaspor",                 "TSL"),
    ("Çaykur Rizespor",                    "Rizespor",                  "TSL"),
    ("Denizlispor",                        "Denizlispor",               "TSL"),
    ("Elazığspor",                         "Elazigspor",                "TSL"),
    ("Eskişehirspor",                      "Eskisehirspor",             "TSL"),
    ("Eyüpspor",                           "Eyupspor",                  "TSL"),
    ("Fatih Karagümrük",                   "Fatih Karagumruk",          "TSL"),
    ("Fenerbahçe SK",                      "Fenerbahce",                "TSL"),
    ("Galatasaray SK",                     "Galatasaray",               "TSL"),
    ("Gaziantep FK",                       "Gaziantep FK",              "TSL"),
    ("Gaziantepspor",                      "Gaziantepspor",             "TSL"),
    ("Gençlerbirliği SK",                  "Genclerbirligi",            "TSL"),
    ("Giresunspor",                        "Giresunspor",               "TSL"),
    ("Göztepe",                            "Goztepe",                   "TSL"),
    ("Hatayspor",                          "Hatayspor",                 "TSL"),
    ("İstanbulspor",                       "Istanbulspor",              "TSL"),
    ("Kasımpaşa SK",                       "Kasimpasa",                 "TSL"),
    ("Kayserispor",                        "Kayserispor",               "TSL"),
    ("Kardemir Karabükspor",               "Karabukspor",               "TSL"),
    ("Kocaelispor",                        "Kocaelispor",               "TSL"),
    ("Konyaspor",                          "Konyaspor",                 "TSL"),
    ("MKE Ankaragücü",                     "Ankaragucu",                "TSL"),
    ("Manisaspor",                         "Manisaspor",                "TSL"),
    ("Mersin İdmanyurdu",                  "Mersin Idmanyurdu",         "TSL"),
    ("Orduspor",                           "Orduspor",                  "TSL"),
    ("Sakaryaspor",                        "Sakaryaspor",               "TSL"),
    ("Samsunspor",                         "Samsunspor",                "TSL"),
    ("Sivasspor",                          "Sivasspor",                 "TSL"),
    ("Trabzonspor",                        "Trabzonspor",               "TSL"),
    ("Yeni Malatyaspor",                   "Yeni Malatyaspor",          "TSL"),
]

# Group by league for cleaner output
LEAGUES = ["PL", "PD", "SA", "BL1", "FL1", "TSL"]

print("=" * 110)
print(f"{'football-data.org':<40} {'The Odds API':<30} {'L-Tokens':<25} {'R-Tokens':<25} {'Score':>6}  Result")
print("=" * 110)

failures = []
passes = []

for league in LEAGUES:
    teams = [(fd, odds, lg) for fd, odds, lg in ALL_TEAMS if lg == league]
    print(f"\n--- {league} ({len(teams)} teams) ---")
    for fd_name, odds_name, lg in teams:
        tokens_l = team_name_tokens(fd_name)
        tokens_r = team_name_tokens(odds_name)
        score = team_name_similarity(fd_name, odds_name)
        ok = score >= THRESHOLD
        status = "OK" if ok else "** FAIL **"
        if not ok:
            failures.append((league, fd_name, odds_name, score, tokens_l, tokens_r))
        else:
            passes.append(fd_name)
        print(f"  {fd_name:<40} {odds_name:<30} {str(tokens_l):<25} {str(tokens_r):<25} {score:>6.4f}  {status}")

print("\n" + "=" * 110)
print(f"PASSED: {len(passes)} / {len(ALL_TEAMS)}")
if failures:
    print(f"\nFAILED ({len(failures)}):")
    for league, fd, odds, score, tl, tr in failures:
        print(f"  [{league}] '{fd}' vs '{odds}' => score={score:.4f}")
        print(f"         fd-tokens={tl}  odds-tokens={tr}")
else:
    print("All team name pairs matched successfully!")
