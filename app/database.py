"""SQLite database initialization, Pydantic models, and CRUD helpers."""

import hashlib
import os
import re
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Iterator
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

from pydantic import BaseModel, ConfigDict, Field

DEFAULT_DB_PATH = Path(__file__).resolve().parent.parent / "news_aggregator.db"
MMT_TZ = timezone(timedelta(hours=6, minutes=30))

TRACKING_PARAMS = frozenset(
    {
        "utm_source",
        "utm_medium",
        "utm_campaign",
        "utm_term",
        "utm_content",
        "fbclid",
        "gclid",
        "mc_cid",
        "mc_eid",
        "ref",
    }
)


class ArticleCreate(BaseModel):
    """Validated input model for saving an article."""

    model_config = ConfigDict(extra="ignore")

    id: str = Field(..., min_length=64, max_length=64)
    category: str = Field(..., min_length=1)
    source: str = Field(..., min_length=1)
    title: str = Field(..., min_length=1)
    url: str = Field(..., min_length=1)
    brief: str = Field(default="", max_length=280)
    published_at: str
    published_ts: int


class ArticleOut(BaseModel):
    """Validated output model returned to the API/UI."""

    model_config = ConfigDict(extra="ignore")

    id: str
    category: str
    source: str
    title: str
    url: str
    brief: str
    published_at: str
    published_ts: int
    dismissed: bool = False
    saved: bool = False
    related_sources: list[str] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Near-duplicate story detection (same event reported by different outlets)
# ---------------------------------------------------------------------------
DEDUP_WINDOW_SECONDS = 4 * 86400  # compare against stories from the last 4 days
DEDUP_JACCARD_THRESHOLD = 0.55  # overlap / union of meaningful title words
DEDUP_CONTAINMENT_THRESHOLD = 0.8  # overlap / smaller title (handles short vs long headlines)
DEDUP_MIN_TOKENS = 4  # titles with fewer meaningful words are never merged
RELATED_SEPARATOR = " | "

_TITLE_TOKEN_RE = re.compile(r"[a-z0-9]+")
_PUBLISHER_SUFFIX_RE = re.compile(r"\s+[-|–—]\s+[^-|–—]{2,60}$")
_STOPWORDS = frozenset(
    """
    a an the and or but of in on at to for from by with as is are was were be been being
    it its this that these those after before over under into amid against about than then
    says said say new news report reports reported update updates live latest how why what
    who will would could should may might can has have had not no up out off more most
    """.split()
)


def _split_related(raw: object) -> list[str]:
    """Convert the stored related_sources text into a clean list."""
    if not isinstance(raw, str) or not raw.strip():
        return []
    return [s.strip() for s in raw.split(RELATED_SEPARATOR) if s.strip()]


def title_signature(title: str) -> frozenset[str]:
    """Reduce a headline to its meaningful words (lowercase, no publisher suffix or stopwords)."""
    cleaned = _PUBLISHER_SUFFIX_RE.sub("", title.strip()).lower()
    return frozenset(
        tok
        for tok in _TITLE_TOKEN_RE.findall(cleaned)
        if len(tok) > 2 and tok not in _STOPWORDS and not tok.isdigit()
    )


def is_near_duplicate(sig_a: frozenset[str], sig_b: frozenset[str]) -> bool:
    """Return True when two headline signatures describe the same story."""
    if len(sig_a) < DEDUP_MIN_TOKENS or len(sig_b) < DEDUP_MIN_TOKENS:
        return False
    overlap = len(sig_a & sig_b)
    if overlap < 3:
        return False
    jaccard = overlap / len(sig_a | sig_b)
    containment = overlap / min(len(sig_a), len(sig_b))
    return jaccard >= DEDUP_JACCARD_THRESHOLD or containment >= DEDUP_CONTAINMENT_THRESHOLD


class _DedupIndex:
    """Inverted word index so each new headline is only compared with plausible matches."""

    def __init__(self) -> None:
        self._sigs: dict[str, frozenset[str]] = {}
        self._by_token: dict[str, set[str]] = {}

    def add(self, article_id: str, sig: frozenset[str]) -> None:
        self._sigs[article_id] = sig
        for tok in sig:
            self._by_token.setdefault(tok, set()).add(article_id)

    def find_match(self, sig: frozenset[str]) -> str | None:
        if len(sig) < DEDUP_MIN_TOKENS:
            return None
        hits: dict[str, int] = {}
        for tok in sig:
            for cand in self._by_token.get(tok, ()):
                hits[cand] = hits.get(cand, 0) + 1
        # Check the strongest candidates first
        for cand, shared in sorted(hits.items(), key=lambda kv: kv[1], reverse=True):
            if shared < 3:
                break
            if is_near_duplicate(sig, self._sigs[cand]):
                return cand
        return None


class ArticlesResponse(BaseModel):
    """Response payload for GET /api/articles."""

    articles: list[ArticleOut]
    counts: dict[str, int]
    total_unread: int


class DismissCategoryRequest(BaseModel):
    """Request payload for POST /api/articles/dismiss-category."""

    category: str = Field(..., min_length=1)


class MarketCalibration(BaseModel):
    """Optional user-calibrated Yangon street market base rates stored in SQLite."""

    model_config = ConfigDict(extra="ignore")

    usd_mmk: float | None = Field(default=None, gt=0)
    eur_mmk: float | None = Field(default=None, gt=0)
    sgd_mmk: float | None = Field(default=None, gt=0)
    thb_mmk: float | None = Field(default=None, gt=0)
    gold_16pae_mmk: int | None = Field(default=None, gt=0)
    updated_at: str | None = None
    pin: str | None = None


class MarketTick(BaseModel):
    """Single intraday Yangon FX & Gold snapshot with step-by-step price deltas."""

    recorded_ts: int
    mmt_date: str
    mmt_time: str
    usd_mmk: float
    eur_mmk: float
    sgd_mmk: float
    thb_mmk: float
    gold_16pae_mmk: int
    gold_15pae_mmk: int
    gold_spot_usd: float
    source_tag: str = "live"
    usd_delta: float = 0.0
    eur_delta: float = 0.0
    sgd_delta: float = 0.0
    thb_delta: float = 0.0
    gold_16pae_delta: int = 0
    gold_15pae_delta: int = 0


class MarketDaySummary(BaseModel):
    """Daily aggregated summary (Open, Close, High, Low, Day Change, and all intraday updates)."""

    mmt_date: str
    label: str
    update_count: int
    usd_open: float
    usd_close: float
    usd_high: float
    usd_low: float
    usd_day_change: float
    eur_close: float
    eur_day_change: float
    sgd_close: float
    sgd_high: float
    sgd_low: float
    sgd_day_change: float
    thb_close: float
    thb_high: float
    thb_low: float
    thb_day_change: float
    gold_16pae_open: int
    gold_16pae_close: int
    gold_16pae_high: int
    gold_16pae_low: int
    gold_16pae_day_change: int
    gold_15pae_close: int
    gold_15pae_day_change: int
    gold_spot_close: float
    ticks: list[MarketTick]


class MarketHistoryResponse(BaseModel):
    """7-day daily and intraday price change history for Myanmar FX and Gold."""

    days: list[MarketDaySummary]
    total_snapshots: int
    window_days: int = 7


def canonicalize_url(raw_url: str) -> str:
    """Normalize URL by stripping tracking parameters and fragments before hashing."""
    cleaned = raw_url.strip()
    if not cleaned:
        return ""
    try:
        parsed = urlparse(cleaned)
        scheme = (parsed.scheme or "https").lower()
        netloc = parsed.netloc.lower()
        path = parsed.path or "/"
        if path != "/" and path.endswith("/"):
            path = path.rstrip("/")
        filtered_query = [
            (k, v)
            for k, v in parse_qsl(parsed.query, keep_blank_values=True)
            if k.lower() not in TRACKING_PARAMS
        ]
        filtered_query.sort()
        query_str = urlencode(filtered_query)
        return urlunparse((scheme, netloc, path, "", query_str, ""))
    except Exception:
        return cleaned


def compute_article_id(raw_url: str) -> str:
    """Compute SHA-256 hex digest of the canonical URL."""
    canonical = canonicalize_url(raw_url)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def get_db_path() -> Path:
    """Return configured SQLite database file path."""
    env_path = os.environ.get("NEWS_DB_PATH")
    if env_path:
        return Path(env_path)
    return DEFAULT_DB_PATH


@contextmanager
def get_connection(db_path: Path | None = None) -> Iterator[sqlite3.Connection]:
    """Context manager yielding a configured SQLite connection."""
    target_path = db_path or get_db_path()
    conn = sqlite3.connect(str(target_path), timeout=15.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db(db_path: Path | None = None) -> None:
    """Create the articles table and indexes if they do not exist, and run migrations."""
    with get_connection(db_path) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS articles (
                id TEXT PRIMARY KEY,
                category TEXT NOT NULL,
                source TEXT NOT NULL,
                title TEXT NOT NULL,
                url TEXT NOT NULL,
                brief TEXT NOT NULL,
                published_at TEXT NOT NULL,
                published_ts INTEGER NOT NULL,
                dismissed INTEGER NOT NULL DEFAULT 0,
                saved INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );
            """
        )
        try:
            conn.execute("ALTER TABLE articles ADD COLUMN saved INTEGER NOT NULL DEFAULT 0;")
        except sqlite3.OperationalError:
            pass
        try:
            conn.execute("ALTER TABLE articles ADD COLUMN related_sources TEXT NOT NULL DEFAULT '';")
        except sqlite3.OperationalError:
            pass
        conn.execute(
            """
            CREATE INDEX IF NOT EXISTS idx_articles_active
            ON articles (dismissed, category, published_ts DESC);
            """
        )
        conn.execute(
            """
            CREATE INDEX IF NOT EXISTS idx_articles_saved
            ON articles (saved, published_ts DESC);
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS market_calibration (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                usd_mmk REAL,
                eur_mmk REAL,
                sgd_mmk REAL,
                thb_mmk REAL,
                gold_16pae_mmk INTEGER,
                updated_at TEXT NOT NULL
            );
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS market_snapshots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                recorded_ts INTEGER NOT NULL,
                mmt_date TEXT NOT NULL,
                mmt_time TEXT NOT NULL,
                usd_mmk REAL NOT NULL,
                eur_mmk REAL NOT NULL,
                sgd_mmk REAL NOT NULL,
                thb_mmk REAL NOT NULL,
                gold_16pae_mmk INTEGER NOT NULL,
                gold_15pae_mmk INTEGER NOT NULL,
                gold_spot_usd REAL NOT NULL,
                source_tag TEXT NOT NULL DEFAULT 'live'
            );
            """
        )
        conn.execute(
            """
            CREATE INDEX IF NOT EXISTS idx_market_snapshots_date_ts
            ON market_snapshots (mmt_date DESC, recorded_ts ASC);
            """
        )
        # SQLite FTS5 Full-Text Search virtual table + automatic sync triggers
        conn.execute(
            """
            CREATE VIRTUAL TABLE IF NOT EXISTS articles_fts USING fts5(
                title,
                brief,
                source,
                category,
                content='articles',
                content_rowid='rowid'
            );
            """
        )
        conn.execute(
            """
            CREATE TRIGGER IF NOT EXISTS articles_fts_ai AFTER INSERT ON articles BEGIN
                INSERT INTO articles_fts(rowid, title, brief, source, category)
                VALUES (new.rowid, new.title, new.brief, new.source, new.category);
            END;
            """
        )
        conn.execute(
            """
            CREATE TRIGGER IF NOT EXISTS articles_fts_ad AFTER DELETE ON articles BEGIN
                INSERT INTO articles_fts(articles_fts, rowid, title, brief, source, category)
                VALUES ('delete', old.rowid, old.title, old.brief, old.source, old.category);
            END;
            """
        )
        conn.execute(
            """
            CREATE TRIGGER IF NOT EXISTS articles_fts_au AFTER UPDATE OF title, brief, source, category ON articles BEGIN
                INSERT INTO articles_fts(articles_fts, rowid, title, brief, source, category)
                VALUES ('delete', old.rowid, old.title, old.brief, old.source, old.category);
                INSERT INTO articles_fts(rowid, title, brief, source, category)
                VALUES (new.rowid, new.title, new.brief, new.source, new.category);
            END;
            """
        )
        # Rebuild FTS index if articles exist and FTS is out of sync (e.g. first migration)
        art_cnt_row = conn.execute("SELECT COUNT(*) AS cnt FROM articles;").fetchone()
        fts_cnt_row = conn.execute("SELECT COUNT(*) AS cnt FROM articles_fts;").fetchone()
        if art_cnt_row and fts_cnt_row and int(art_cnt_row["cnt"]) != int(fts_cnt_row["cnt"]):
            conn.execute("INSERT INTO articles_fts(articles_fts) VALUES('rebuild');")


def upsert_articles(
    articles: list[ArticleCreate], db_path: Path | None = None
) -> int:
    """Insert new articles, merging near-duplicate stories from other outlets into the existing card.

    When a headline matches a story already stored in the last few days, the new article is NOT
    inserted; instead its source name is appended to the original's related_sources list.
    """
    if not articles:
        return 0
    now_iso = datetime.now(timezone.utc).isoformat()
    cutoff_ts = int(datetime.now(timezone.utc).timestamp()) - DEDUP_WINDOW_SECONDS
    inserted = 0
    with get_connection(db_path) as conn:
        index = _DedupIndex()
        sources_by_id: dict[str, str] = {}
        for row in conn.execute(
            "SELECT id, title, source FROM articles WHERE published_ts >= ?;",
            (cutoff_ts,),
        ).fetchall():
            index.add(str(row["id"]), title_signature(str(row["title"])))
            sources_by_id[str(row["id"])] = str(row["source"])

        for article in articles:
            exists = conn.execute(
                "SELECT 1 FROM articles WHERE id = ?;", (article.id,)
            ).fetchone()
            if exists:
                continue

            sig = title_signature(article.title)
            match_id = index.find_match(sig)
            if match_id is not None:
                if sources_by_id.get(match_id) != article.source:
                    row = conn.execute(
                        "SELECT related_sources FROM articles WHERE id = ?;", (match_id,)
                    ).fetchone()
                    related = _split_related(row["related_sources"]) if row else []
                    if article.source not in related and len(related) < 12:
                        related.append(article.source)
                        conn.execute(
                            "UPDATE articles SET related_sources = ? WHERE id = ?;",
                            (RELATED_SEPARATOR.join(related), match_id),
                        )
                continue

            cursor = conn.execute(
                """
                INSERT INTO articles (
                    id, category, source, title, url, brief,
                    published_at, published_ts, dismissed, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
                ON CONFLICT(id) DO NOTHING;
                """,
                (
                    article.id,
                    article.category,
                    article.source,
                    article.title,
                    article.url,
                    article.brief,
                    article.published_at,
                    article.published_ts,
                    now_iso,
                ),
            )
            if cursor.rowcount > 0:
                inserted += 1
                index.add(article.id, sig)
                sources_by_id[article.id] = article.source
    return inserted


def merge_existing_duplicates(db_path: Path | None = None) -> int:
    """One-time cleanup: fold near-duplicate unsaved stories already in the DB into the oldest copy."""
    removed = 0
    with get_connection(db_path) as conn:
        rows = conn.execute(
            """
            SELECT id, title, source, saved, related_sources
            FROM articles
            ORDER BY published_ts ASC;
            """
        ).fetchall()
        index = _DedupIndex()
        meta: dict[str, tuple[str, list[str]]] = {}
        for row in rows:
            aid = str(row["id"])
            sig = title_signature(str(row["title"]))
            match_id = index.find_match(sig)
            if match_id is not None and int(row["saved"]) == 0:
                keep_source, related = meta[match_id]
                src = str(row["source"])
                for extra in [src, *_split_related(row["related_sources"])]:
                    if extra != keep_source and extra not in related and len(related) < 12:
                        related.append(extra)
                conn.execute("DELETE FROM articles WHERE id = ?;", (aid,))
                removed += 1
                continue
            index.add(aid, sig)
            meta[aid] = (str(row["source"]), _split_related(row["related_sources"]))

        for aid, (_, related) in meta.items():
            conn.execute(
                "UPDATE articles SET related_sources = ? WHERE id = ?;",
                (RELATED_SEPARATOR.join(related), aid),
            )
    return removed


def get_active_articles(
    category: str | None = None,
    limit: int = 300,
    db_path: Path | None = None,
) -> list[ArticleOut]:
    """Retrieve articles ordered by newest first (active feeds limited to the last 7 days)."""
    now_ts = int(datetime.now(timezone.utc).timestamp())
    cutoff_ts = now_ts - (7 * 86400)

    with get_connection(db_path) as conn:
        if category == "Saved":
            rows = conn.execute(
                """
                SELECT id, category, source, title, url, brief,
                       published_at, published_ts, dismissed, saved, related_sources
                FROM articles
                WHERE saved = 1
                ORDER BY published_ts DESC
                LIMIT ?;
                """,
                (limit,),
            ).fetchall()
        elif category == "All Myanmar":
            rows = conn.execute(
                """
                SELECT id, category, source, title, url, brief,
                       published_at, published_ts, dismissed, saved, related_sources
                FROM articles
                WHERE dismissed = 0 AND published_ts >= ? AND category LIKE 'Myanmar%'
                ORDER BY published_ts DESC
                LIMIT ?;
                """,
                (cutoff_ts, limit),
            ).fetchall()
        elif category == "All World":
            rows = conn.execute(
                """
                SELECT id, category, source, title, url, brief,
                       published_at, published_ts, dismissed, saved, related_sources
                FROM articles
                WHERE dismissed = 0 AND published_ts >= ? AND category NOT LIKE 'Myanmar%'
                ORDER BY published_ts DESC
                LIMIT ?;
                """,
                (cutoff_ts, limit),
            ).fetchall()
        elif category and category != "All":
            rows = conn.execute(
                """
                SELECT id, category, source, title, url, brief,
                       published_at, published_ts, dismissed, saved, related_sources
                FROM articles
                WHERE dismissed = 0 AND published_ts >= ? AND category = ?
                ORDER BY published_ts DESC
                LIMIT ?;
                """,
                (cutoff_ts, category, limit),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT id, category, source, title, url, brief,
                       published_at, published_ts, dismissed, saved, related_sources
                FROM articles
                WHERE dismissed = 0 AND published_ts >= ?
                ORDER BY published_ts DESC
                LIMIT ?;
                """,
                (cutoff_ts, limit),
            ).fetchall()

    return [
        ArticleOut(
            id=str(row["id"]),
            category=str(row["category"]),
            source=str(row["source"]),
            title=str(row["title"]),
            url=str(row["url"]),
            brief=str(row["brief"]),
            published_at=str(row["published_at"]),
            published_ts=int(row["published_ts"]),
            dismissed=bool(row["dismissed"]),
            saved=bool(row["saved"]) if "saved" in row.keys() else False,
            related_sources=_split_related(row["related_sources"]) if "related_sources" in row.keys() else [],
        )
        for row in rows
    ]


def search_articles(
    query: str,
    category: str | None = None,
    limit: int = 150,
    db_path: Path | None = None,
) -> list[ArticleOut]:
    """Full-text prefix search over title, brief, source, and category via SQLite FTS5."""
    tokens = re.findall(r"\w+", query.strip())
    if not tokens:
        return get_active_articles(category=category, limit=limit, db_path=db_path)

    fts_expr = " AND ".join(f'"{tok}"*' for tok in tokens[:10])
    now_ts = int(datetime.now(timezone.utc).timestamp())
    cutoff_ts = now_ts - (7 * 86400)

    where_clauses = ["articles_fts MATCH ?"]
    params: list[object] = [fts_expr]

    if category == "Saved":
        where_clauses.append("a.saved = 1")
    else:
        where_clauses.append("a.dismissed = 0")
        where_clauses.append("a.published_ts >= ?")
        params.append(cutoff_ts)
        if category == "All Myanmar":
            where_clauses.append("a.category LIKE 'Myanmar%'")
        elif category == "All World":
            where_clauses.append("a.category NOT LIKE 'Myanmar%'")
        elif category and category != "All":
            where_clauses.append("a.category = ?")
            params.append(category)

    params.append(limit)
    sql = f"""
        SELECT a.id, a.category, a.source, a.title, a.url, a.brief,
               a.published_at, a.published_ts, a.dismissed, a.saved, a.related_sources
        FROM articles_fts
        JOIN articles a ON a.rowid = articles_fts.rowid
        WHERE {' AND '.join(where_clauses)}
        ORDER BY bm25(articles_fts), a.published_ts DESC
        LIMIT ?;
    """

    with get_connection(db_path) as conn:
        rows = conn.execute(sql, tuple(params)).fetchall()

    return [
        ArticleOut(
            id=str(row["id"]),
            category=str(row["category"]),
            source=str(row["source"]),
            title=str(row["title"]),
            url=str(row["url"]),
            brief=str(row["brief"]),
            published_at=str(row["published_at"]),
            published_ts=int(row["published_ts"]),
            dismissed=bool(row["dismissed"]),
            saved=bool(row["saved"]) if "saved" in row.keys() else False,
            related_sources=_split_related(row["related_sources"]) if "related_sources" in row.keys() else [],
        )
        for row in rows
    ]


def get_unread_counts(db_path: Path | None = None) -> dict[str, int]:
    """Return unread counts for the last 7 days grouped by category plus section & saved totals."""
    now_ts = int(datetime.now(timezone.utc).timestamp())
    cutoff_ts = now_ts - (7 * 86400)

    with get_connection(db_path) as conn:
        rows = conn.execute(
            """
            SELECT category, COUNT(*) AS cnt
            FROM articles
            WHERE dismissed = 0 AND published_ts >= ?
            GROUP BY category;
            """,
            (cutoff_ts,),
        ).fetchall()
        counts = {str(row["category"]): int(row["cnt"]) for row in rows}
        saved_row = conn.execute(
            """
            SELECT COUNT(*) AS cnt
            FROM articles
            WHERE saved = 1;
            """
        ).fetchone()
        counts["Saved"] = int(saved_row["cnt"]) if saved_row else 0

        # Compute Section roll-up counts
        counts["All Myanmar"] = sum(v for k, v in counts.items() if k.startswith("Myanmar") and k != "Saved")
        counts["All World"] = sum(v for k, v in counts.items() if not k.startswith("Myanmar") and k not in ("Saved", "All Myanmar"))

        return counts


def toggle_save_article(article_id: str, db_path: Path | None = None) -> bool:
    """Toggle the bookmark/saved status of an article, returning the new state."""
    with get_connection(db_path) as conn:
        row = conn.execute(
            "SELECT saved FROM articles WHERE id = ?;", (article_id,)
        ).fetchone()
        if row is None:
            return False
        current_saved = int(row["saved"]) if "saved" in row.keys() else 0
        new_saved = 0 if current_saved == 1 else 1
        conn.execute(
            "UPDATE articles SET saved = ? WHERE id = ?;",
            (new_saved, article_id),
        )
        return bool(new_saved)


def dismiss_article(article_id: str, db_path: Path | None = None) -> bool:
    """Flag a single article as dismissed so it never appears again."""
    with get_connection(db_path) as conn:
        cursor = conn.execute(
            """
            UPDATE articles
            SET dismissed = 1
            WHERE id = ?;
            """,
            (article_id,),
        )
        return cursor.rowcount > 0


def dismiss_category_articles(
    category: str, db_path: Path | None = None
) -> int:
    """Flag all currently visible articles in a category (or 'All') as dismissed."""
    with get_connection(db_path) as conn:
        if category == "All":
            cursor = conn.execute(
                """
                UPDATE articles
                SET dismissed = 1
                WHERE dismissed = 0;
                """
            )
        elif category == "All Myanmar":
            cursor = conn.execute(
                """
                UPDATE articles
                SET dismissed = 1
                WHERE dismissed = 0 AND category LIKE 'Myanmar%';
                """
            )
        elif category == "All World":
            cursor = conn.execute(
                """
                UPDATE articles
                SET dismissed = 1
                WHERE dismissed = 0 AND category NOT LIKE 'Myanmar%';
                """
            )
        else:
            cursor = conn.execute(
                """
                UPDATE articles
                SET dismissed = 1
                WHERE dismissed = 0 AND category = ?;
                """,
                (category,),
            )
        return int(cursor.rowcount)


def purge_non_dismissed_by_categories(
    categories: list[str], db_path: Path | None = None
) -> int:
    """Delete non-dismissed articles in given categories so fresh filtered feeds replace them."""
    if not categories:
        return 0
    placeholders = ", ".join("?" for _ in categories)
    with get_connection(db_path) as conn:
        cursor = conn.execute(
            f"""
            DELETE FROM articles
            WHERE dismissed = 0 AND category IN ({placeholders});
            """,
            tuple(categories),
        )
        return int(cursor.rowcount)


def purge_old_articles(max_age_days: int = 7, db_path: Path | None = None) -> int:
    """Permanently delete un-saved articles older than max_age_days (default 7 days)."""
    now_ts = int(datetime.now(timezone.utc).timestamp())
    cutoff_ts = now_ts - (max_age_days * 86400)
    with get_connection(db_path) as conn:
        cursor = conn.execute(
            """
            DELETE FROM articles
            WHERE published_ts < ? AND saved = 0;
            """,
            (cutoff_ts,),
        )
        return int(cursor.rowcount)


def get_market_calibration(db_path: Path | None = None) -> MarketCalibration | None:
    """Retrieve user-calibrated Yangon street rates if configured."""
    with get_connection(db_path) as conn:
        row = conn.execute(
            """
            SELECT usd_mmk, eur_mmk, sgd_mmk, thb_mmk, gold_16pae_mmk, updated_at
            FROM market_calibration
            WHERE id = 1;
            """
        ).fetchone()
    if row is None:
        return None
    return MarketCalibration(
        usd_mmk=float(row["usd_mmk"]) if row["usd_mmk"] is not None else None,
        eur_mmk=float(row["eur_mmk"]) if row["eur_mmk"] is not None else None,
        sgd_mmk=float(row["sgd_mmk"]) if row["sgd_mmk"] is not None else None,
        thb_mmk=float(row["thb_mmk"]) if row["thb_mmk"] is not None else None,
        gold_16pae_mmk=int(row["gold_16pae_mmk"]) if row["gold_16pae_mmk"] is not None else None,
        updated_at=str(row["updated_at"]) if row["updated_at"] is not None else None,
    )


def save_market_calibration(
    cal: MarketCalibration, db_path: Path | None = None
) -> MarketCalibration:
    """Save or update user-calibrated Yangon street market rates."""
    now_str = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    with get_connection(db_path) as conn:
        conn.execute(
            """
            INSERT INTO market_calibration (
                id, usd_mmk, eur_mmk, sgd_mmk, thb_mmk, gold_16pae_mmk, updated_at
            )
            VALUES (1, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                usd_mmk = excluded.usd_mmk,
                eur_mmk = excluded.eur_mmk,
                sgd_mmk = excluded.sgd_mmk,
                thb_mmk = excluded.thb_mmk,
                gold_16pae_mmk = excluded.gold_16pae_mmk,
                updated_at = excluded.updated_at;
            """,
            (
                cal.usd_mmk,
                cal.eur_mmk,
                cal.sgd_mmk,
                cal.thb_mmk,
                cal.gold_16pae_mmk,
                now_str,
            ),
        )
    return cal.model_copy(update={"updated_at": now_str})


def clear_market_calibration(db_path: Path | None = None) -> None:
    """Clear manual calibration and revert to live scraped/calculated street rates."""
    with get_connection(db_path) as conn:
        conn.execute("DELETE FROM market_calibration WHERE id = 1;")


def purge_old_market_snapshots(max_days: int = 7, db_path: Path | None = None) -> int:
    """Keep only the most recent `max_days` (default 7 calendar days in MMT) of market snapshots."""
    today_mmt = datetime.now(MMT_TZ).date()
    cutoff_date = (today_mmt - timedelta(days=max(1, max_days) - 1)).isoformat()
    with get_connection(db_path) as conn:
        cursor = conn.execute(
            "DELETE FROM market_snapshots WHERE mmt_date < ?;",
            (cutoff_date,),
        )
        return int(cursor.rowcount)


def count_distinct_market_days(db_path: Path | None = None) -> int:
    """Return how many distinct MMT calendar days currently exist in market_snapshots."""
    today_mmt = datetime.now(MMT_TZ).date()
    cutoff_date = (today_mmt - timedelta(days=6)).isoformat()
    with get_connection(db_path) as conn:
        row = conn.execute(
            "SELECT COUNT(DISTINCT mmt_date) AS cnt FROM market_snapshots WHERE mmt_date >= ?;",
            (cutoff_date,),
        ).fetchone()
    return int(row["cnt"]) if row else 0


def record_market_snapshot(
    *,
    usd_mmk: float,
    eur_mmk: float,
    sgd_mmk: float,
    thb_mmk: float,
    gold_16pae_mmk: int,
    gold_15pae_mmk: int,
    gold_spot_usd: float,
    source_tag: str = "live",
    recorded_ts: int | None = None,
    force: bool = False,
    db_path: Path | None = None,
) -> bool:
    """Record a new intraday market snapshot when rates change (or on first check of the MMT day)."""
    ts = recorded_ts if recorded_ts is not None else int(datetime.now(timezone.utc).timestamp())
    dt_mmt = datetime.fromtimestamp(ts, tz=MMT_TZ)
    mmt_date = dt_mmt.strftime("%Y-%m-%d")
    mmt_time = dt_mmt.strftime("%H:%M")

    with get_connection(db_path) as conn:
        last = conn.execute(
            """
            SELECT id, recorded_ts, usd_mmk, eur_mmk, sgd_mmk, thb_mmk, gold_16pae_mmk, source_tag
            FROM market_snapshots
            WHERE mmt_date = ?
            ORDER BY recorded_ts DESC, id DESC
            LIMIT 1;
            """,
            (mmt_date,),
        ).fetchone()

        if last is not None and not force:
            changed = (
                (str(last["source_tag"]) == "historical_est" and source_tag != "historical_est")
                or abs(usd_mmk - float(last["usd_mmk"])) >= 1.0
                or abs(eur_mmk - float(last["eur_mmk"])) >= 1.0
                or abs(sgd_mmk - float(last["sgd_mmk"])) >= 1.0
                or abs(thb_mmk - float(last["thb_mmk"])) >= 0.1
                or abs(gold_16pae_mmk - int(last["gold_16pae_mmk"])) >= 5000
            )
            if not changed:
                return False
            # Coalesce rapid micro-changes within 10 minutes into the latest intraday slot
            if 0 <= (ts - int(last["recorded_ts"])) < 600:
                conn.execute(
                    """
                    UPDATE market_snapshots
                    SET recorded_ts = ?, mmt_time = ?, usd_mmk = ?, eur_mmk = ?,
                        sgd_mmk = ?, thb_mmk = ?, gold_16pae_mmk = ?, gold_15pae_mmk = ?,
                        gold_spot_usd = ?, source_tag = ?
                    WHERE id = ?;
                    """,
                    (
                        ts,
                        mmt_time,
                        round(usd_mmk, 0),
                        round(eur_mmk, 0),
                        round(sgd_mmk, 0),
                        round(thb_mmk, 1),
                        int(gold_16pae_mmk),
                        int(gold_15pae_mmk),
                        round(gold_spot_usd, 2),
                        source_tag,
                        int(last["id"]),
                    ),
                )
                return True

        conn.execute(
            """
            INSERT INTO market_snapshots (
                recorded_ts, mmt_date, mmt_time, usd_mmk, eur_mmk, sgd_mmk, thb_mmk,
                gold_16pae_mmk, gold_15pae_mmk, gold_spot_usd, source_tag
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
            """,
            (
                ts,
                mmt_date,
                mmt_time,
                round(usd_mmk, 0),
                round(eur_mmk, 0),
                round(sgd_mmk, 0),
                round(thb_mmk, 1),
                int(gold_16pae_mmk),
                int(gold_15pae_mmk),
                round(gold_spot_usd, 2),
                source_tag,
            ),
        )
    purge_old_market_snapshots(7, db_path)
    return True


def bulk_insert_market_snapshots(
    rows: list[tuple[int, str, str, float, float, float, float, int, int, float, str]],
    db_path: Path | None = None,
) -> int:
    """Insert historical backfill snapshots only for MMT dates that do not yet have data."""
    if not rows:
        return 0
    inserted = 0
    with get_connection(db_path) as conn:
        existing_dates = {
            str(r["mmt_date"])
            for r in conn.execute("SELECT DISTINCT mmt_date FROM market_snapshots;").fetchall()
        }
        to_insert = [r for r in rows if r[1] not in existing_dates]
        if to_insert:
            conn.executemany(
                """
                INSERT INTO market_snapshots (
                    recorded_ts, mmt_date, mmt_time, usd_mmk, eur_mmk, sgd_mmk, thb_mmk,
                    gold_16pae_mmk, gold_15pae_mmk, gold_spot_usd, source_tag
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
                """,
                to_insert,
            )
            inserted = len(to_insert)
    purge_old_market_snapshots(7, db_path)
    return inserted


def _format_mmt_day_label(mmt_date_str: str, today_str: str, yesterday_str: str) -> str:
    """Format YYYY-MM-DD into a human-friendly Myanmar market day label."""
    try:
        d = datetime.strptime(mmt_date_str, "%Y-%m-%d").date()
        short = d.strftime("%a, %b %-d")
    except ValueError:
        short = mmt_date_str
    if mmt_date_str == today_str:
        return f"Today · {short}"
    if mmt_date_str == yesterday_str:
        return f"Yesterday · {short}"
    return short


def get_market_history(max_days: int = 7, db_path: Path | None = None) -> MarketHistoryResponse:
    """Return up to `max_days` (default 7) of daily and intraday FX/Gold price changes."""
    now_mmt = datetime.now(MMT_TZ).date()
    today_str = now_mmt.isoformat()
    yesterday_str = (now_mmt - timedelta(days=1)).isoformat()
    cutoff_date = (now_mmt - timedelta(days=max(1, max_days) - 1)).isoformat()
    # Also fetch 1 extra prior day's closing snapshot (if present) so the 7th day's daily delta is exact
    prior_date = (now_mmt - timedelta(days=max(1, max_days))).isoformat()

    with get_connection(db_path) as conn:
        raw_rows = conn.execute(
            """
            SELECT recorded_ts, mmt_date, mmt_time, usd_mmk, eur_mmk, sgd_mmk, thb_mmk,
                   gold_16pae_mmk, gold_15pae_mmk, gold_spot_usd, source_tag
            FROM market_snapshots
            WHERE mmt_date >= ?
            ORDER BY mmt_date ASC, recorded_ts ASC, id ASC;
            """,
            (prior_date,),
        ).fetchall()

    if not raw_rows:
        return MarketHistoryResponse(days=[], total_snapshots=0, window_days=max_days)

    ticks_by_date: dict[str, list[MarketTick]] = {}
    prev_row: sqlite3.Row | None = None

    for row in raw_rows:
        d_str = str(row["mmt_date"])
        usd = float(row["usd_mmk"])
        eur = float(row["eur_mmk"])
        sgd = float(row["sgd_mmk"])
        thb = float(row["thb_mmk"])
        g16 = int(row["gold_16pae_mmk"])
        g15 = int(row["gold_15pae_mmk"])
        spot = float(row["gold_spot_usd"])

        if prev_row is not None:
            usd_delta = round(usd - float(prev_row["usd_mmk"]), 1)
            eur_delta = round(eur - float(prev_row["eur_mmk"]), 1)
            sgd_delta = round(sgd - float(prev_row["sgd_mmk"]), 1)
            thb_delta = round(thb - float(prev_row["thb_mmk"]), 2)
            g16_delta = g16 - int(prev_row["gold_16pae_mmk"])
            g15_delta = g15 - int(prev_row["gold_15pae_mmk"])
        else:
            usd_delta = eur_delta = sgd_delta = thb_delta = 0.0
            g16_delta = g15_delta = 0

        prev_row = row
        if d_str < cutoff_date:
            continue

        ticks_by_date.setdefault(d_str, []).append(
            MarketTick(
                recorded_ts=int(row["recorded_ts"]),
                mmt_date=d_str,
                mmt_time=str(row["mmt_time"]),
                usd_mmk=usd,
                eur_mmk=eur,
                sgd_mmk=sgd,
                thb_mmk=thb,
                gold_16pae_mmk=g16,
                gold_15pae_mmk=g15,
                gold_spot_usd=spot,
                source_tag=str(row["source_tag"]),
                usd_delta=usd_delta,
                eur_delta=eur_delta,
                sgd_delta=sgd_delta,
                thb_delta=thb_delta,
                gold_16pae_delta=g16_delta,
                gold_15pae_delta=g15_delta,
            )
        )

    # Find prior day close if available before cutoff_date
    prior_closes: tuple[float, float, float, float, int, int] | None = None
    for row in raw_rows:
        if str(row["mmt_date"]) < cutoff_date:
            prior_closes = (
                float(row["usd_mmk"]),
                float(row["eur_mmk"]),
                float(row["sgd_mmk"]),
                float(row["thb_mmk"]),
                int(row["gold_16pae_mmk"]),
                int(row["gold_15pae_mmk"]),
            )

    day_summaries_asc: list[MarketDaySummary] = []
    for d_str in sorted(ticks_by_date.keys()):
        day_ticks = ticks_by_date[d_str]
        first = day_ticks[0]
        last = day_ticks[-1]

        if prior_closes is not None:
            p_usd, p_eur, p_sgd, p_thb, p_g16, p_g15 = prior_closes
        else:
            p_usd = first.usd_mmk
            p_eur = first.eur_mmk
            p_sgd = first.sgd_mmk
            p_thb = first.thb_mmk
            p_g16 = first.gold_16pae_mmk
            p_g15 = first.gold_15pae_mmk

        day_summaries_asc.append(
            MarketDaySummary(
                mmt_date=d_str,
                label=_format_mmt_day_label(d_str, today_str, yesterday_str),
                update_count=len(day_ticks),
                usd_open=first.usd_mmk,
                usd_close=last.usd_mmk,
                usd_high=max(t.usd_mmk for t in day_ticks),
                usd_low=min(t.usd_mmk for t in day_ticks),
                usd_day_change=round(last.usd_mmk - p_usd, 1),
                eur_close=last.eur_mmk,
                eur_day_change=round(last.eur_mmk - p_eur, 1),
                sgd_close=last.sgd_mmk,
                sgd_high=max(t.sgd_mmk for t in day_ticks),
                sgd_low=min(t.sgd_mmk for t in day_ticks),
                sgd_day_change=round(last.sgd_mmk - p_sgd, 1),
                thb_close=last.thb_mmk,
                thb_high=max(t.thb_mmk for t in day_ticks),
                thb_low=min(t.thb_mmk for t in day_ticks),
                thb_day_change=round(last.thb_mmk - p_thb, 2),
                gold_16pae_open=first.gold_16pae_mmk,
                gold_16pae_close=last.gold_16pae_mmk,
                gold_16pae_high=max(t.gold_16pae_mmk for t in day_ticks),
                gold_16pae_low=min(t.gold_16pae_mmk for t in day_ticks),
                gold_16pae_day_change=last.gold_16pae_mmk - p_g16,
                gold_15pae_close=last.gold_15pae_mmk,
                gold_15pae_day_change=last.gold_15pae_mmk - p_g15,
                gold_spot_close=last.gold_spot_usd,
                ticks=day_ticks,
            )
        )
        prior_closes = (
            last.usd_mmk,
            last.eur_mmk,
            last.sgd_mmk,
            last.thb_mmk,
            last.gold_16pae_mmk,
            last.gold_15pae_mmk,
        )

    day_summaries_desc = list(reversed(day_summaries_asc))[:max_days]
    total_snaps = sum(d.update_count for d in day_summaries_desc)
    return MarketHistoryResponse(
        days=day_summaries_desc,
        total_snapshots=total_snaps,
        window_days=max_days,
    )



