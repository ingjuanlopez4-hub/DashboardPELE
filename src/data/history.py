"""
Price and order book history.

Two complementary series feed the same table:
  - prices: Polymarket's public series, available back to 2022, no bid or ask.
  - books: what this process observes from now on, with the best levels.

Each public price is the first observation of its interval, so replaying it at
the interval's start does not reveal the future (checked against one-minute
data on 2026-12-28).
"""

import asyncio
import json
import logging
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any, Optional

from src.data.database import MarketInfo, OrderBookSnapshot, PolymarketDatabase, TokenInfo
from src.data.market_discovery import (
    CLOB_SEMAPHORE, GAMMA_SEMAPHORE, MarketDiscoveryManager, sorted_levels,
)
from src.data.market_tracker import TrackedMarket

logger = logging.getLogger("history")

DATA_API_BASE = "https://data-api.polymarket.com"
# Three-hour and twelve-hour points are permanent; finer ones expire.
RESOLUTIONS = {"30m": 1800, "3h": 10800, "12h": 43200}
BOOK_LEVELS = 20
BOOK_BATCH = 50


def to_db_time(epoch_seconds: float) -> str:
    """UTC in the format SQLite's datetime('now') writes, so strings compare."""
    return datetime.fromtimestamp(epoch_seconds, timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def split_series(
    points: list[dict[str, Any]], market_closed: bool, payout: Decimal,
) -> tuple[list[tuple[str, Decimal, int]], Optional[tuple[str, Decimal]]]:
    """Separate tradable prices from the terminal point.

    The terminal point has resolution 0. In a resolved market it is the payout,
    which must never look like a price the backtest could have traded at.
    """
    prices: list[tuple[str, Decimal, int]] = []
    settlement = None
    for point in points:
        try:
            at = to_db_time(int(point["timestamp"]))
            price = Decimal(str(point["price"]))
            resolution = int(point["resolution_seconds"])
        except (ArithmeticError, KeyError, TypeError, ValueError):
            continue
        if resolution > 0:
            if 0 < price < 1:
                prices.append((at, price, resolution))
        elif market_closed and price == payout:
            settlement = (at, price)
    return prices, settlement


def parse_book(raw: dict[str, Any], market_id: str) -> OrderBookSnapshot:
    snap = MarketDiscoveryManager._parse_order_book(raw, market_id, str(raw["asset_id"]))
    for side, descending in (("bids", True), ("asks", False)):
        levels = sorted_levels(raw.get(side), descending)[:BOOK_LEVELS]
        setattr(snap, side, json.dumps([[level["price"], level["size"]] for level in levels]))
    if str(raw.get("timestamp") or "").isdigit():
        snap.source_time = to_db_time(int(raw["timestamp"]) / 1000)
    return snap


def reference_token(market: MarketInfo) -> Optional[TokenInfo]:
    """The outcome whose price describes the market: YES, or the first one."""
    tokens = [token for token in market.tokens if token.token_id]
    return next((token for token in tokens if token.outcome.upper() == "YES"), tokens[0] if tokens else None)


class HistoryCollector:
    def __init__(self, db: PolymarketDatabase, client: Optional[MarketDiscoveryManager] = None) -> None:
        self._db = db
        self._client = client or MarketDiscoveryManager(db)

    async def close(self) -> None:
        await self._client.close()

    async def top_markets(self, limit: int, closed: bool = False) -> list[MarketInfo]:
        """Most traded markets, open or already closed."""
        markets: dict[str, MarketInfo] = {}
        for offset in range(0, limit, 100):
            rows = await self._client._fetch_json(f"{self._client._gamma_base}/markets", GAMMA_SEMAPHORE, {
                "closed": str(closed).lower(), "order": "volumeNum" if closed else "volume24hr",
                "ascending": "false", "limit": str(min(100, limit - offset)), "offset": str(offset),
                "include_tag": "true",
            })
            if not rows:
                break
            for row in rows:
                try:
                    market = MarketInfo.from_api(row)
                except (ArithmeticError, TypeError, ValueError) as exc:
                    logger.warning("Skipping an unreadable market: %s", exc)
                    continue
                market.tags = [tag.get("label", "") if isinstance(tag, dict) else str(tag) for tag in market.tags]
                if reference_token(market):
                    markets[market.id] = market
        found = list(markets.values())
        await self._db.upsert_markets_bulk(found)
        for market in found:
            for token in market.tokens:
                if token.token_id:
                    await self._db.upsert_token(token)
        return found

    async def _price_points(self, token_id: str, resolution: int) -> list[dict[str, Any]]:
        points: list[dict[str, Any]] = []
        params = {"token_id": token_id, "interval": "max", "bucket_seconds": str(resolution)}
        while True:
            page = await self._client._fetch_json(f"{DATA_API_BASE}/v2/prices-history", CLOB_SEMAPHORE, params)
            if not isinstance(page, dict) or not isinstance(page.get("data"), list):
                raise ValueError("Unexpected price history response")
            points.extend(page["data"])
            cursor = (page.get("pagination") or {}).get("next_cursor")
            if not cursor:
                return points
            params = {**params, "cursor": cursor}

    async def backfill(self, markets: list[MarketInfo], resolution: int) -> dict[str, int]:
        """Download each market's series. Repeating it only adds what is new."""
        totals = {"markets": 0, "points": 0, "settlements": 0, "failed": 0}
        # Downloads overlap but writes do not: concurrent writes share one
        # cached SQLite statement and fail with "API misuse".
        writing = asyncio.Lock()

        async def one(market: MarketInfo) -> None:
            token = reference_token(market)
            assert token is not None
            try:
                points = await self._price_points(token.token_id, resolution)
            except Exception as exc:  # one market must not stop the rest
                logger.warning("No history for %s: %s", market.question[:60], exc)
                totals["failed"] += 1
                return
            prices, settlement = split_series(points, market.closed, token.price)
            async with writing:
                totals["points"] += await self._db.insert_price_history(market.id, token.token_id, prices)
                totals["markets"] += bool(prices)
                if settlement:
                    await self._db.upsert_settlement(market.id, token.token_id, settlement[1], settlement[0])
                    totals["settlements"] += 1

        await asyncio.gather(*(one(market) for market in markets))
        return totals

    async def record_books(self, markets: list[MarketInfo]) -> int:
        """Store one observation of each market's book. Returns how many."""
        by_token = {token.token_id: market.id for market in markets if (token := reference_token(market))}
        tokens = list(by_token)
        stored = 0
        for start in range(0, len(tokens), BOOK_BATCH):
            batch = tokens[start:start + BOOK_BATCH]
            session = await self._client._get_session()
            async with session.post(
                f"{self._client._clob_base}/books", json=[{"token_id": token} for token in batch], timeout=30,
            ) as response:
                response.raise_for_status()
                books = await response.json()
            for raw in books:
                market_id = by_token.get(str(raw.get("asset_id")))
                if market_id is None:
                    continue
                snap = parse_book(raw, market_id)
                if snap.best_bid >= snap.best_ask > 0:
                    logger.warning("Ignoring a crossed book for market %s", market_id)
                    continue
                await self._db.insert_orderbook_snapshot(snap)
                stored += 1
        return stored


async def markets_with_history(db: PolymarketDatabase) -> list[TrackedMarket]:
    """Every stored market that can be replayed, open or resolved."""
    tracked = []
    for market_id in dict.fromkeys(row["market_id"] for row in await db.history_coverage()):
        market = await db.get_market(market_id)
        if market is None:
            continue
        market.tokens = await db.get_tokens_for_market(market_id)
        token = reference_token(market)
        history = await db.get_token_price_history(token.token_id) if token else []
        if len(history) < 2:
            continue
        # First known price, never the current one: today's price is the future.
        first = OrderBookSnapshot(market_id=market_id, token_id=token.token_id, mid_price=Decimal(history[0]["mid_price"]))
        tracked.append(TrackedMarket(market=market, tokens=market.tokens, snapshots={token.token_id: first}))
    return tracked
