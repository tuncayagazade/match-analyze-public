from dataclasses import dataclass

from scraper_app.models import InternalScrapeRequest


@dataclass
class IntelligenceResult:
    injuries: list[str]
    suspensions: list[str]
    lineups: list[str]
    form_notes: list[str]
    warnings: list[str]


class MatchContextIntelligenceAdapter:
    key = "match-context"

    def collect(self, request: InternalScrapeRequest) -> IntelligenceResult:
        notes = [
            f"{request.match.homeTeam.name} vs {request.match.awayTeam.name} in {request.match.league}.",
            f"Kickoff timezone: {request.match.kickoffTimezone or 'UTC'}."
        ]

        warnings: list[str] = []
        if request.match.source.dataState != "fresh":
            warnings.append("Base match context is not fully fresh, so downstream intelligence may be degraded.")

        if request.match.form:
            notes.append("Preloaded form snapshots were received from the Node sync layer.")
        else:
            warnings.append("No preloaded form snapshots were available in the official-data handoff.")

        return IntelligenceResult(
            injuries=[f"{request.match.homeTeam.name}: injuries feed integration pending live source adapter."],
            suspensions=[f"{request.match.awayTeam.name}: suspension feed integration pending live source adapter."],
            lineups=["Projected lineup adapter is ready for live source integration near kickoff."],
            form_notes=notes,
            warnings=warnings,
        )


class AvailabilityIntelligenceAdapter:
    key = "availability"

    def collect(self, request: InternalScrapeRequest) -> IntelligenceResult:
        warnings: list[str] = []
        if request.targets:
            notes = [f"Requested source targets: {', '.join(request.targets)}."]
        else:
            notes = ["No specific scrape targets were requested; using adapter defaults."]

        if request.match.status and request.match.status not in {"NS", "TBD"}:
            warnings.append("Fixture status is no longer pre-match, so some lineup signals may already be stale.")

        return IntelligenceResult(
            injuries=[],
            suspensions=[],
            lineups=[],
            form_notes=notes,
            warnings=warnings,
        )


INTELLIGENCE_ADAPTERS = [
    MatchContextIntelligenceAdapter(),
    AvailabilityIntelligenceAdapter(),
]
