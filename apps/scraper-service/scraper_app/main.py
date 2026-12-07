from fastapi import FastAPI

from datetime import UTC, datetime

from scraper_app.models import (
    IntelligencePayload,
    InternalRefereeProfileRequest,
    InternalScrapeRequest,
    OddsPayload,
    RefereeProfile,
    RefereeProfilePayload,
)
from scraper_app.services.intelligence import collect_match_intelligence
from scraper_app.services.odds import collect_odds
from scraper_app.services.openai_web_enrichment import collect_referee_profile

app = FastAPI(title="scraper-service", version="0.1.0")


@app.get("/health")
def health() -> dict[str, bool]:
    return {"ok": True}


@app.post("/internal/scrape/intelligence", response_model=IntelligencePayload)
def scrape_intelligence(request: InternalScrapeRequest) -> IntelligencePayload:
    return collect_match_intelligence(request)


@app.post("/internal/scrape/odds", response_model=OddsPayload)
def scrape_odds(request: InternalScrapeRequest) -> OddsPayload:
    return collect_odds(request)


@app.post("/internal/scrape/referee-profile", response_model=RefereeProfilePayload)
def scrape_referee_profile(request: InternalRefereeProfileRequest) -> RefereeProfilePayload:
    collected_at = datetime.now(UTC).isoformat()
    result = collect_referee_profile(request.match)
    if result is None:
        return RefereeProfilePayload(
            profile=None,
            provider="parallel-search",
            dataState="partial",
            collectedAt=collected_at,
            warnings=["Web referee-profile enrichment is disabled or no referee is assigned."],
        )

    profile = None
    if result.sampleSize > 0:
        profile = RefereeProfile(
            referee=result.referee,
            sampleSize=result.sampleSize,
            foulsPerMatch=result.foulsPerMatch,
            cardsPerMatch=result.cardsPerMatch,
            yellowCardsPerMatch=result.yellowCardsPerMatch,
            redCardsPerMatch=result.redCardsPerMatch,
            penaltiesPerMatch=result.penaltiesPerMatch,
            varMomentsPerMatch=result.varMomentsPerMatch,
            homePenaltyShare=result.homePenaltyShare,
            homeFoulDifferential=result.homeFoulDifferential,
            homeCardDifferential=result.homeCardDifferential,
            shrinkageWeight=0.0
            if result.sampleSize < 5
            else round(result.sampleSize / (result.sampleSize + 20), 4),
            source="parallel-search",
            computedAt=collected_at,
            sourceUrls=result.sourceUrls,
            warnings=result.warnings,
        )

    return RefereeProfilePayload(
        profile=profile,
        provider="parallel-search",
        dataState="fresh" if profile is not None and not result.warnings else "partial",
        collectedAt=collected_at,
        warnings=result.warnings,
    )
