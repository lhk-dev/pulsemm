"""FastAPI entrypoint serving the Personal News Aggregator, Weather & Myanmar Market API and UI."""

import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import os
from pathlib import Path
import time
from typing import AsyncIterator

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles
import httpx
from pydantic import BaseModel

from app.database import (
    ArticleOut,
    ArticlesResponse,
    DismissCategoryRequest,
    MarketCalibration,
    MarketHistoryResponse,
    clear_market_calibration,
    dismiss_article,
    dismiss_category_articles,
    get_active_articles,
    get_market_history,
    get_unread_counts,
    init_db,
    merge_existing_duplicates,
    purge_old_articles,
    purge_old_market_snapshots,
    save_market_calibration,
    search_articles,
    toggle_save_article,
    upsert_articles,
)
from app.feeds_config import FEEDS_CONFIG
from app.fetcher import (
    FeedHealthSnapshot,
    MarketResponse,
    RefreshSummary,
    WeatherResponse,
    fetch_all_feeds,
    fetch_market_rates,
    fetch_weather,
    get_last_feed_health,
)

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"


class DismissSingleResponse(BaseModel):
    """Response model for dismissing a single article."""

    id: str
    dismissed: bool


class ToggleSaveResponse(BaseModel):
    """Response model for toggling save/bookmark status of an article."""

    id: str
    saved: bool


class DismissCategoryResponse(BaseModel):
    """Response model for dismissing all visible articles in a category."""

    category: str
    dismissed_count: int


MARKET_POLL_INTERVAL_SECONDS = 900  # 15 minutes (captures 3-6+ daily FX/Gold shifts)


async def _background_auto_refresh_loop() -> None:
    """Poll Yangon FX/Gold rates every 15 minutes and refresh RSS feeds every 30 minutes."""
    tick = 0
    while True:
        await asyncio.sleep(MARKET_POLL_INTERVAL_SECONDS)
        tick += 1
        try:
            await fetch_market_rates()
            await asyncio.to_thread(purge_old_market_snapshots, 7)
        except Exception:
            pass
        if tick % 2 == 0:
            try:
                articles, _ = await fetch_all_feeds()
                await asyncio.to_thread(upsert_articles, articles)
                await asyncio.to_thread(purge_old_articles, 7)
            except Exception:
                continue


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    """Initialize SQLite schema, purge expired (>7d) articles & market logs, and start background loop."""
    init_db()
    await asyncio.to_thread(purge_old_articles, 7)
    await asyncio.to_thread(purge_old_market_snapshots, 7)
    await asyncio.to_thread(merge_existing_duplicates)
    refresh_task = asyncio.create_task(_background_auto_refresh_loop())
    try:
        yield
    finally:
        refresh_task.cancel()


app = FastAPI(
    title="Personal News & Myanmar Market Hub",
    description="Zero-cost local RSS aggregator (90 feeds), Yangon weather, and Myanmar currency & gold tracker.",
    version="1.0.0",
    lifespan=lifespan,
)

if STATIC_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.get("/", response_class=HTMLResponse)
async def serve_index() -> HTMLResponse:
    """Serve the single-page minimalist news dashboard."""
    index_file = STATIC_DIR / "index.html"
    if not index_file.exists():
        raise HTTPException(status_code=404, detail="Frontend index.html not found")
    content = await asyncio.to_thread(index_file.read_text, encoding="utf-8")
    return HTMLResponse(content=content)


@app.get("/api/categories")
async def list_categories() -> dict[str, list[str]]:
    """Return the ordered list of 9 configured categories."""
    return {"categories": list(FEEDS_CONFIG.keys())}


@app.get("/api/articles", response_model=ArticlesResponse)
async def list_articles(
    category: str | None = Query(default=None, description="Filter by category name"),
    q: str | None = Query(default=None, description="Full-text search query (SQLite FTS5)"),
    limit: int = Query(default=300, ge=1, le=1000),
) -> ArticlesResponse:
    """Return non-dismissed articles (or FTS5 search results) and unread counts per category."""
    if q and q.strip():
        articles = await asyncio.to_thread(search_articles, q.strip(), category, limit)
    else:
        articles = await asyncio.to_thread(get_active_articles, category, limit)
    raw_counts = await asyncio.to_thread(get_unread_counts)

    ordered_counts: dict[str, int] = {}
    ordered_counts["Saved"] = raw_counts.get("Saved", 0)
    ordered_counts["All Myanmar"] = raw_counts.get("All Myanmar", 0)
    ordered_counts["All World"] = raw_counts.get("All World", 0)
    for cat in FEEDS_CONFIG:
        ordered_counts[cat] = raw_counts.get(cat, 0)

    total_unread = sum(
        v for k, v in raw_counts.items() if k not in ("Saved", "All Myanmar", "All World")
    )
    return ArticlesResponse(
        articles=articles,
        counts=ordered_counts,
        total_unread=total_unread,
    )


_last_refresh_ts: float = 0.0
REFRESH_COOLDOWN_SECONDS: float = 60.0


@app.post("/api/refresh", response_model=RefreshSummary)
async def refresh_feeds() -> RefreshSummary:
    """Fetch all 180 RSS feeds concurrently, store new articles in SQLite, and purge >7d stories with 60s cooldown."""
    global _last_refresh_ts
    now = time.monotonic()
    if now - _last_refresh_ts < REFRESH_COOLDOWN_SECONDS:
        remaining = int(REFRESH_COOLDOWN_SECONDS - (now - _last_refresh_ts))
        raise HTTPException(
            status_code=429,
            detail=f"Cooldown active. Please wait {remaining} seconds before refreshing feeds again.",
        )
    _last_refresh_ts = now
    articles, summary = await fetch_all_feeds()
    inserted = await asyncio.to_thread(upsert_articles, articles)
    await asyncio.to_thread(purge_old_articles, 7)
    return summary.model_copy(update={"inserted_articles": inserted})


@app.post("/api/articles/{article_id}/toggle-save", response_model=ToggleSaveResponse)
async def toggle_save(article_id: str) -> ToggleSaveResponse:
    """Toggle saved/bookmark status of an article for the Read Later tab."""
    new_state = await asyncio.to_thread(toggle_save_article, article_id)
    return ToggleSaveResponse(id=article_id, saved=new_state)


@app.post("/api/articles/{article_id}/dismiss", response_model=DismissSingleResponse)
async def dismiss_single_article(article_id: str) -> DismissSingleResponse:
    """Mark a single article as dismissed in SQLite so it never appears again."""
    updated = await asyncio.to_thread(dismiss_article, article_id)
    if not updated:
        raise HTTPException(status_code=404, detail="Article not found")
    return DismissSingleResponse(id=article_id, dismissed=True)


@app.post("/api/articles/dismiss-category", response_model=DismissCategoryResponse)
async def dismiss_category(payload: DismissCategoryRequest) -> DismissCategoryResponse:
    """Mark all visible articles in the specified category (or 'All') as dismissed."""
    count = await asyncio.to_thread(dismiss_category_articles, payload.category)
    return DismissCategoryResponse(
        category=payload.category,
        dismissed_count=count,
    )


@app.get("/api/weather", response_model=WeatherResponse)
async def get_weather() -> WeatherResponse:
    """Return current Yangon weather and daily forecast from Open-Meteo."""
    return await fetch_weather()


@app.get("/api/market", response_model=MarketResponse)
async def get_market() -> MarketResponse:
    """Return live Myanmar currency exchange rates, Gold reference, and 7-day intraday history."""
    return await fetch_market_rates()


@app.get("/api/market/history", response_model=MarketHistoryResponse)
async def market_history(
    days: int = Query(default=7, ge=1, le=7, description="Number of days (up to 7) in MMT"),
) -> MarketHistoryResponse:
    """Return up to 7 days of daily summaries and intraday (3-6x/day) FX & Gold changes."""
    hist = await asyncio.to_thread(get_market_history, days)
    if not hist.days:
        await fetch_market_rates()
        hist = await asyncio.to_thread(get_market_history, days)
    return hist


@app.post("/api/market/calibrate", response_model=MarketResponse)
async def calibrate_market(payload: MarketCalibration) -> MarketResponse:
    """Save custom Yangon street market rates and log an intraday change (protected by ADMIN_PIN)."""
    expected_pin = os.getenv("ADMIN_PIN", "$Billionaire3")
    if payload.pin != expected_pin:
        raise HTTPException(status_code=403, detail="Invalid Admin PIN")
    await asyncio.to_thread(save_market_calibration, payload)
    return await fetch_market_rates(force_snapshot=True)


@app.delete("/api/market/calibrate", response_model=MarketResponse)
async def reset_market_calibration(
    pin: str | None = Query(default=None),
) -> MarketResponse:
    """Clear manual calibration and revert to live auto-scraped Yangon street rates (protected by ADMIN_PIN)."""
    expected_pin = os.getenv("ADMIN_PIN", "$Billionaire3")
    if pin != expected_pin:
        raise HTTPException(status_code=403, detail="Invalid Admin PIN")
    await asyncio.to_thread(clear_market_calibration)
    return await fetch_market_rates(force_snapshot=True)


@app.get("/api/health/feeds", response_model=FeedHealthSnapshot)
async def feed_health() -> FeedHealthSnapshot:
    """Return per-category and failed-feed observability metrics from the latest refresh cycle."""
    return get_last_feed_health()


class BriefingItem(BaseModel):
    """Single headline entry inside the Morning Brief."""

    title: str
    source: str
    category: str
    url: str


class BriefingSection(BaseModel):
    """Grouped briefing section."""

    heading: str
    items: list[BriefingItem]


class MorningBriefResponse(BaseModel):
    """Executive 60-second briefing combining top Myanmar, Cyber/AI, World, and Market signals."""

    generated_at: str
    mode: str
    executive_summary: str
    market_line: str
    sections: list[BriefingSection]


def _pick_distinct(articles: list[ArticleOut], count: int) -> list[BriefingItem]:
    """Select top distinct stories (avoiding duplicate titles) for the briefing."""
    seen: set[str] = set()
    picked: list[BriefingItem] = []
    for art in articles:
        key = art.title.strip().lower()[:60]
        if key in seen:
            continue
        seen.add(key)
        picked.append(
            BriefingItem(
                title=art.title,
                source=art.source,
                category=art.category,
                url=art.url,
            )
        )
        if len(picked) >= count:
            break
    return picked


@app.get("/api/briefing", response_model=MorningBriefResponse)
async def morning_brief() -> MorningBriefResponse:
    """Generate a 60-second Morning Brief using Gemini API if configured, or smart extractive summary."""
    myanmar_arts = await asyncio.to_thread(get_active_articles, "All Myanmar", 25)
    cyber_arts = await asyncio.to_thread(
        get_active_articles, "Cybersecurity & Threat Intel", 15
    )
    ai_arts = await asyncio.to_thread(get_active_articles, "AI", 10)
    crisis_arts = await asyncio.to_thread(get_active_articles, "Crisis & Geopolitics", 15)
    market = await fetch_market_rates()

    usd = next((c for c in market.currencies if c.code == "USD"), None)
    sgd = next((c for c in market.currencies if c.code == "SGD"), None)
    thb = next((c for c in market.currencies if c.code == "THB"), None)
    market_line = (
        f"USD/MMK {int(usd.market_est_mmk):,} Ks · "
        f"SGD/MMK {int(sgd.market_est_mmk):,} Ks · "
        f"THB/MMK {thb.market_est_mmk:.1f} Ks · "
        f"16 Pae Gold {market.gold.market_16pae_mmk_tical:,} Ks/tical"
        if (usd and sgd and thb)
        else "Yangon FX & Gold live ticker active"
    )

    sections = [
        BriefingSection(heading="Myanmar Watch", items=_pick_distinct(myanmar_arts, 5)),
        BriefingSection(
            heading="Cybersecurity & AI Radar",
            items=_pick_distinct(cyber_arts + ai_arts, 4),
        ),
        BriefingSection(
            heading="Global Crisis & Geopolitics",
            items=_pick_distinct(crisis_arts, 4),
        ),
    ]

    mode = "extractive"
    executive_summary = (
        f"Tracking {len(myanmar_arts)} active Myanmar dispatches, "
        f"{len(cyber_arts)} cybersecurity alerts, and {len(crisis_arts)} global geopolitical updates. "
        "Review the top priority headlines below or set GEMINI_API_KEY for AI prose synthesis."
    )

    gemini_key = os.getenv("GEMINI_API_KEY", "").strip()
    if gemini_key:
        prompt_lines = [
            "Write a concise 4-bullet executive morning briefing (under 120 words, plain English, no markdown headers) "
            "covering: (1) Myanmar situation, (2) Yangon FX/Gold, (3) Cybersecurity/AI, (4) Global geopolitics.",
            f"Market: {market_line}",
        ]
        for sec in sections:
            prompt_lines.append(f"\n{sec.heading}:")
            for item in sec.items:
                prompt_lines.append(f"- {item.title} ({item.source})")
        try:
            async with httpx.AsyncClient(timeout=12.0) as client:
                resp = await client.post(
                    f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key={gemini_key}",
                    json={
                        "contents": [{"parts": [{"text": "\n".join(prompt_lines)}]}]
                    },
                )
                if resp.status_code == 200:
                    payload = resp.json()
                    cand = payload.get("candidates", [{}])[0]
                    parts = cand.get("content", {}).get("parts", [])
                    ai_text = "".join(
                        p.get("text", "") for p in parts if isinstance(p, dict)
                    ).strip()
                    if ai_text:
                        executive_summary = ai_text
                        mode = "ai"
        except Exception:
            pass

    return MorningBriefResponse(
        generated_at=datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        mode=mode,
        executive_summary=executive_summary,
        market_line=market_line,
        sections=sections,
    )

