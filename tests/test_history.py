"""Price and order book history: nothing invented, nothing from the future."""

import asyncio
import json
from contextlib import asynccontextmanager
from types import SimpleNamespace
from decimal import Decimal as D

import aiohttp
import aiosqlite
import numpy as np
import pytest

from scripts import history as cli
from src.data.database import MarketInfo, PolymarketDatabase
from src.data.history import (
    HistoryCollector, markets_with_history, parse_book, reference_token, split_series, to_db_time,
)
from src.data.market_discovery import MarketDiscoveryManager
from src.whitepaper.strategy_runner import StrategyBacktestRunner

START = 1_700_006_400


def gamma(market_id="1", closed=False, prices='["0.4", "0.6"]', **extra):
    return {
        "id": market_id, "conditionId": f"0x{market_id}", "question": f"Market {market_id}?", "slug": "m",
        "outcomes": '["Yes", "No"]', "outcomePrices": prices, "clobTokenIds": json.dumps([f"{market_id}01", f"{market_id}02"]),
        "volumeNum": 1000, "liquidityNum": 10, "orderPriceMinTickSize": 0.01, "closed": closed, "active": True, **extra,
    }


def point(index, price, resolution=10800):
    return {"timestamp": START + index * 10800, "price": price, "resolution_seconds": resolution}


def page(points, cursor=None):
    return {"data": points, "pagination": {"has_more": bool(cursor), "next_cursor": cursor}}


@pytest.fixture
async def db():
    database = await PolymarketDatabase.create(":memory:")
    yield database
    await database.close()


class FakeClient(MarketDiscoveryManager):
    """The real client with its network calls answered by the test."""

    def __init__(self, listing=None, history=None, books=None):
        super().__init__(db=None)
        self.listing, self.history, self.books, self.requests = listing or {}, history, books, []

    async def _fetch_json(self, url, semaphore, params=None):
        self.requests.append(params)
        await asyncio.sleep(0)
        return self.listing[params["closed"]] if url.endswith("/markets") else self.history(params)

    async def _get_session(self):
        @asynccontextmanager
        async def post(url, json, timeout):
            assert url == "https://clob.polymarket.com/books"
            if self.books is None:
                raise aiohttp.ClientError("down")

            async def body():
                return self.books
            yield SimpleNamespace(raise_for_status=lambda: None, json=body)
        return SimpleNamespace(post=post)


async def test_real_book_order_gives_the_real_best_prices():
    # The CLOB sends the worst level first; more than five levels matter.
    raw = {
        "asset_id": "101",
        "bids": [{"price": str(p / 100), "size": "10"} for p in range(1, 41)],
        "asks": [{"price": str(p / 100), "size": "10"} for p in range(99, 41, -1)],
    }
    snap = parse_book(raw, "1")
    assert (snap.best_bid, snap.best_ask, snap.mid_price) == (D("0.4"), D("0.42"), D("0.41"))
    bids = json.loads(snap.bids)
    assert bids[0] == ["0.4", "10"] and len(bids) == 20
    assert snap.bid_depth_5 == D("19.00")  # 10 × (0.40 + 0.39 + 0.38 + 0.37 + 0.36)


def test_the_payout_is_never_a_price():
    points = [point(0, 0.4), point(1, 1), point(2, "x"), point(3, 1, 0)]
    prices, settlement = split_series(points, True, D("1"))
    assert prices == [("2023-11-15 00:00:00", D("0.4"), 10800)]
    assert settlement == ("2023-11-15 09:00:00", D("1"))
    # The last trade of an open market, or a last trade that is not the payout.
    assert split_series([point(3, 0.5, 0)], False, D("0.5"))[1] is None
    assert split_series([point(3, 0.97, 0)], True, D("1"))[1] is None


async def test_backfill_pages_and_can_be_repeated(db):
    market = MarketInfo.from_api(gamma(closed=True, prices='["0", "1"]'))
    await db.upsert_markets_bulk([market])
    pages = {None: page([point(0, 0.5), point(1, 0.4)], "next"), "next": page([point(2, 0.1), point(3, 0, 0)])}
    collector = HistoryCollector(db, FakeClient(history=lambda params: pages[params.get("cursor")]))
    for expected in (3, 0):
        totals = await collector.backfill([market], 10800)
        assert totals == {"markets": 1, "points": expected, "settlements": 1, "failed": 0}
    rows = await db.get_token_price_history("101")
    assert [row["mid_price"] for row in rows] == ["0.5", "0.4", "0.1"]
    assert (await db.history_coverage())[0]["payout"] == "0"


async def test_many_markets_at_once_and_one_failing(db):
    markets = [MarketInfo.from_api(gamma(str(number))) for number in range(1, 41)]
    await db.upsert_markets_bulk(markets)

    def reply(params):
        return {"error": "?"} if params["token_id"] == "701" else page([point(index, 0.5) for index in range(200)])

    totals = await HistoryCollector(db, FakeClient(history=reply)).backfill(markets, 10800)
    assert totals == {"markets": 39, "points": 39 * 200, "settlements": 0, "failed": 1}


async def test_listing_stores_open_and_closed_markets_with_their_tags(db):
    client = FakeClient({"false": [
        gamma("1", category=None, tags=[{"label": "Politics"}]),
        gamma("2", outcomes='["Up", "Down"]'),
        {**gamma("3"), "clobTokenIds": "[]"},
    ]})
    markets = await HistoryCollector(db, client).top_markets(3)
    assert [market.id for market in markets] == ["1", "2"]
    assert markets[0].tags == ["Politics"] and markets[0].category == ""
    assert reference_token(markets[1]).token_id == "201"
    assert len(await db.get_tokens_for_market("1")) == 2


async def test_recording_stores_levels_and_drops_impossible_books(db):
    markets = [MarketInfo.from_api(gamma(number)) for number in "123"]
    await db.upsert_markets_bulk(markets)
    level = lambda price: [{"price": price, "size": "5"}]  # noqa: E731
    client = FakeClient(books=[
        {"asset_id": "101", "timestamp": f"{START}123", "bids": level("0.40"), "asks": level("0.44")},
        {"asset_id": "201", "bids": level("0.60"), "asks": level("0.44")},
        {"asset_id": "999", "bids": level("0.40"), "asks": level("0.44")},
    ])
    assert await HistoryCollector(db, client).record_books(markets) == 1
    [row] = await db.get_token_price_history("101")
    assert (row["best_bid"], row["best_ask"], row["source"], row["bids"]) == ("0.40", "0.44", "clob_book", '[["0.40", "5"]]')
    assert row["source_time"] == to_db_time(START)


async def test_a_series_is_never_mixed_with_another(db):
    await db.upsert_markets_bulk([MarketInfo.from_api(gamma())])
    points = lambda count, resolution: [(to_db_time(START + i * resolution), D("0.5"), resolution) for i in range(count)]  # noqa: E731
    await db.insert_price_history("1", "101", points(5, 10800) + points(9, 1800))
    snap = parse_book({"asset_id": "101", "bids": [{"price": "0.4", "size": "5"}], "asks": [{"price": "0.5", "size": "5"}]}, "1")
    await db.insert_orderbook_snapshot(snap)
    rows = await db.get_token_price_history("101")
    assert {row["resolution_seconds"] for row in rows} == {1800} and len(rows) == 9
    for _ in range(29):
        await db.insert_orderbook_snapshot(snap)
    assert {row["source"] for row in await db.get_token_price_history("101")} == {"clob_book"}


async def test_an_old_database_is_upgraded_and_its_wrong_quotes_ignored(tmp_path):
    path = str(tmp_path / "old.db")
    async with aiosqlite.connect(path) as old:
        await old.execute("CREATE TABLE orderbook_snapshots (id INTEGER PRIMARY KEY, market_id TEXT, token_id TEXT, best_bid TEXT, "
                          "best_ask TEXT, mid_price TEXT, spread_pct TEXT, depth_2pct TEXT, bid_depth_5 TEXT, ask_depth_5 TEXT, snapshot_time TEXT)")
        await old.execute("INSERT INTO orderbook_snapshots (market_id, token_id, mid_price, snapshot_time) VALUES ('1', '101', '0.5', '2025-01-01 00:00:00')")
        await old.commit()
    for _ in range(2):
        database = await PolymarketDatabase.create(path)
        assert await database.get_token_price_history("101") == []
        assert len(await database.get_orderbook_history("1", "101")) == 1
        await database.close()


async def test_replay_uses_stored_prices_and_not_the_final_one(db):
    market = MarketInfo.from_api(gamma(closed=True, prices='["1", "0"]'))
    await db.upsert_markets_bulk([market])
    for token in market.tokens:
        await db.upsert_token(token)
    await db.insert_price_history("1", "101", [(to_db_time(START + i * 10800), D("0.3"), 10800) for i in range(40)])
    [tracked] = await markets_with_history(db)
    assert tracked.snapshots["101"].mid_price == D("0.3")
    result = await StrategyBacktestRunner(db=db, allow_synthetic=False, persist_trades=False).run_backtest([tracked])
    assert (result.data_source, result.historical_points, result.synthetic_trades) == ("historical", 40, 0)
    # A flat price cannot win: every trade pays the assumed spread and fee.
    assert result.net_pnl <= 0


async def test_the_signal_sees_only_earlier_prices(db, monkeypatch):
    market = MarketInfo.from_api(gamma())
    await db.upsert_markets_bulk([market])
    await db.upsert_token(market.tokens[0])
    values = [D(20 + i) / 100 for i in range(30)]
    await db.insert_price_history("1", "101", [(to_db_time(START + i * 10800), value, 10800) for i, value in enumerate(values)])
    runner, seen = StrategyBacktestRunner(db=db, allow_synthetic=False, persist_trades=False), []
    monkeypatch.setattr(runner, "_generate_signal", lambda price, *_, price_history, **__: seen.append((price, np.array(price_history))))
    await runner.run_backtest(await markets_with_history(db))
    assert len(seen) == 29
    for index, (price, past) in enumerate(seen):
        assert price == values[index]
        assert past.max() <= float(values[max(index - 1, 0)])


async def test_command_line(tmp_path, capsys, monkeypatch):
    path = str(tmp_path / "h.db")
    assert await cli.main(["--db", path, "status"]) == 1
    assert await cli.main(["--db", path, "backtest"]) == 1
    client = FakeClient(
        {"false": [gamma()], "true": [gamma("2", closed=True, prices='["1", "0"]')]},
        lambda _: page([point(i, 0.4 + i % 3 / 100) for i in range(30)]),
    )
    monkeypatch.setattr(cli, "HistoryCollector", lambda database: HistoryCollector(database, client))
    assert await cli.main(["--db", path, "backfill", "--markets", "1", "--resolved", "1"]) == 0
    assert await cli.main(["--db", path, "record", "--markets", "1", "--once"]) == 1
    capsys.readouterr()
    assert await cli.main(["--db", path, "status"]) == 0
    assert "2 series, 60 points" in capsys.readouterr().out
    assert await cli.main(["--db", path, "backtest"]) == 0
    output = capsys.readouterr().out
    assert "Observed prices: 60 in 2 markets" in output and "Portfolio" in output
    assert await cli.main(["--db", path, "backtest", "--no-costs"]) == 0
    assert "Portfolio" not in capsys.readouterr().out
