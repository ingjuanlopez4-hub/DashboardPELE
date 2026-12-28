"""One portfolio over many markets: shared money, real time, no favourites."""

import random
from decimal import Decimal as D

import pytest

from src.data.database import MarketInfo, OrderBookSnapshot, PolymarketDatabase, TokenInfo
from src.data.history import markets_with_history
from src.data.market_tracker import TrackedMarket
from src.whitepaper.robustness_analyzer import RobustnessAnalyzer
from src.whitepaper.strategy_runner import MarketReplay, Opportunity, StrategyBacktestRunner

FREE = {"fee_rate": D("0"), "assumed_half_spread_ticks": D("0")}


def tracked(name: str) -> TrackedMarket:
    tokens = [TokenInfo(token_id=f"{name}-yes", market_id=name, outcome="Yes"), TokenInfo(token_id=f"{name}-no", market_id=name, outcome="No")]
    return TrackedMarket(
        market=MarketInfo(id=name, condition_id=name, question=f"{name}?", category=""), tokens=tokens,
        snapshots={tokens[0].token_id: OrderBookSnapshot(market_id=name, token_id=tokens[0].token_id, mid_price=D("0.5"))},
    )


def replay(name: str, *steps, side: str = "BUY_YES") -> MarketReplay:
    """Steps of (entry time, exit time, entry price, exit price)."""
    signal = {"side": side, "probability": D("0.9") if side == "BUY_YES" else D("0.1"), "ev": D("0.1")}
    return MarketReplay("historical", len(steps) + 1, [
        Opportunity(tracked(name), signal, start, end, D(entry), D(exit_), True, True, False) for start, end, entry, exit_ in steps
    ])


def runner(**params) -> StrategyBacktestRunner:
    # Kelly at these prices always exceeds the position limit.
    return StrategyBacktestRunner(db=None, params={**FREE, "kelly_fraction": D("1"), "max_position_size_pct": D("10"), **params}, persist_trades=False)


def test_two_markets_share_one_balance() -> None:
    result = runner().simulate([replay("a", ("1", "3", "0.5", "0.6")), replay("b", ("2", "4", "0.5", "0.4"))])
    assert [trade.usdc_amount for trade in result.trades] == [D("1000"), D("1000")]
    # At "2" the first position is still open, valued at its cost.
    assert result.trade_pnls == [D("200"), D("-200")]
    assert result.equity_curve == [D("10000"), D("10200"), D("10000")]
    assert result.timestamps == ["1", "3", "4"]
    assert (result.max_open_positions, result.peak_exposure_pct, result.markets_traded) == (2, D("20.00"), 2)


def test_a_position_is_not_known_before_it_closes() -> None:
    # "b" opens after "a" closes, so it is sized with the gain; "c" is not.
    result = runner().simulate([
        replay("a", ("1", "3", "0.5", "1")), replay("b", ("3", "5", "0.5", "0.5")), replay("c", ("2", "6", "0.5", "0.5")),
    ])
    stakes = {trade.market_id: trade.usdc_amount for trade in result.trades}
    assert stakes == {"a": D("1000"), "b": D("1100"), "c": D("1000")}


def test_simultaneous_orders_share_the_limit_in_proportion() -> None:
    replays = [replay(name, ("1", "2", "0.5", "0.5")) for name in "abcdefghij"]
    result = runner().simulate(replays)
    assert {trade.usdc_amount for trade in result.trades} == {D("500")}
    assert (result.peak_exposure_pct, result.reduced_trades, result.skipped_trades) == (D("50.00"), 10, 0)
    assert result.net_pnl == 0
    # With 50 USD to share among 100 markets nothing reaches the minimum.
    small = runner(initial_balance=D("100")).simulate([replay(str(n), ("1", "2", "0.5", "0.5")) for n in range(100)])
    assert (small.total_trades, small.skipped_trades, small.final_balance) == (0, 100, D("100"))


def test_the_order_of_the_markets_changes_nothing() -> None:
    rng = random.Random(7)
    replays = []
    for name in range(25):
        moments = sorted(rng.sample(range(100, 200), 21))
        prices = [f"0.{rng.randrange(20, 80)}" for _ in moments]
        replays.append(replay(f"m{name}", *(
            (str(moments[i]), str(moments[i + 1]), prices[i], prices[i + 1]) for i in range(20)
        ), side=rng.choice(["BUY_YES", "BUY_NO"])))
    first = runner().simulate(replays)
    assert first.reduced_trades > 0 and first.total_trades > 200
    for _ in range(5):
        rng.shuffle(replays)
        other = runner().simulate(replays)
        assert (other.equity_curve, other.timestamps, other.trade_pnls) == (first.equity_curve, first.timestamps, first.trade_pnls)
    # Money is conserved and the limit holds at every moment.
    assert first.final_balance == D("10000") + sum(first.trade_pnls)
    assert first.peak_exposure_pct <= 50
    assert min(first.equity_curve) > 0


def test_dates_never_split_a_trade() -> None:
    data = [replay("a", ("1", "2", "0.5", "0.6"), ("2", "3", "0.5", "0.6"), ("3", "4", "0.5", "0.6"))]
    assert runner().simulate(data, end_date="2").total_trades == 1
    assert runner().simulate(data, start_date="2").total_trades == 2
    assert runner().simulate([]).final_balance == D("10000")


async def stored(payout: str | None, prices: list[str], names: str = "a"):
    db = await PolymarketDatabase.create(":memory:")
    for name in names:
        market = tracked(name)
        market.market.closed = payout is not None
        await db.upsert_market(market.market)
        for token in market.tokens:
            await db.upsert_token(token)
        await db.insert_price_history(name, f"{name}-yes", [(f"2026-01-{day + 1:02} 00:00:00", D(value), 10800) for day, value in enumerate(prices)])
        if payout is not None:
            await db.upsert_settlement(name, f"{name}-yes", D(payout), f"2026-01-{len(prices) + 1:02} 00:00:00")
    return db


@pytest.mark.parametrize("side,payout,won", [("BUY_YES", "1", True), ("BUY_YES", "0", False), ("BUY_NO", "0", True), ("BUY_NO", "0.5", True)])
async def test_the_last_position_of_a_resolved_market_is_paid_out(monkeypatch, side, payout, won) -> None:
    db = await stored(payout, ["0.60", "0.60", "0.60"])
    engine = StrategyBacktestRunner(db=db, allow_synthetic=False, persist_trades=False)
    signal = {"side": side, "probability": D("0.9") if side == "BUY_YES" else D("0.1"), "ev": D("0.1")}
    monkeypatch.setattr(engine, "_generate_signal", lambda *_, **__: signal)
    result = await engine.run_backtest(await markets_with_history(db))
    assert (result.total_trades, result.settled_trades) == (3, 1)
    last = result.trades[-1]
    received = D(payout) if side == "BUY_YES" else 1 - D(payout)
    # Collecting the payout costs nothing: only the purchase paid a fee.
    assert result.trade_pnls[-1] == (last.size * received - last.usdc_amount).quantize(D("0.01"))
    assert (result.trade_pnls[-1] > 0) is won
    before = await engine.run_backtest(await markets_with_history(db), end_date="2026-01-03 00:00:00")
    assert (before.total_trades, before.settled_trades) == (2, 0)
    await db.close()


async def test_signals_of_a_market_do_not_depend_on_the_others() -> None:
    prices = [f"0.{40 + (day * 7) % 20}" for day in range(28)]
    db = await stored(None, prices, "abc")
    markets = await markets_with_history(db)
    engine = StrategyBacktestRunner(db=db, params={"min_edge": D("0")}, allow_synthetic=False, persist_trades=False)
    forward = await engine.run_backtest(markets)
    backward = await engine.run_backtest(markets[::-1])
    assert forward.total_trades > 0
    assert forward.equity_curve == backward.equity_curve
    await db.close()


async def test_holdout_trades_each_half_from_the_full_balance() -> None:
    prices = [f"0.{40 + (day * 7) % 20}" for day in range(28)]
    db = await stored(None, prices, "abcdefgh")
    markets = await markets_with_history(db)
    result = await StrategyBacktestRunner(db=db, params={"min_edge": D("0")}, allow_synthetic=False, persist_trades=False).run_backtest(markets)
    checks = await RobustnessAnalyzer().chronological_holdout(markets, result, db, min_trades=5)
    assert checks["holdout_status"] == "available"
    assert checks["train_pnl"] != checks["test_pnl"]
    await db.close()
