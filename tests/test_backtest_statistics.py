"""Known-answer tests for the statistics that support a trading claim."""

import asyncio
import random
from functools import partial
from decimal import Decimal

import numpy as np
import pytest

from src.analytics.statistics import mean_return_test, sharpe, sortino, value_at_risk
from src.data.database import MarketInfo, OrderBookSnapshot, PolymarketDatabase, TokenInfo, TradeRecord
from src.data.market_tracker import TrackedMarket
from src.strategy.monte_carlo import MonteCarloSimulator
from src.whitepaper.robustness_analyzer import RobustnessAnalyzer
from src.whitepaper.strategy_runner import BacktestResults, StrategyBacktestRunner
from src.whitepaper.whitepaper_generator import WhitepaperGenerator
from whitepaper import WhitepaperGenerator as DocumentGenerator, compute_metrics, significance_test

D = Decimal


def noise(mean: float, n: int = 200, seed: int = 1) -> list[float]:
    return (np.random.default_rng(seed).standard_normal(n) * 0.1 + mean).tolist()


# ── Significance ────────────────────────────────────────────────────────

def test_shuffling_trades_cannot_measure_significance() -> None:
    """Why the former permutation test was removed."""
    values = noise(0.0)
    shuffled = random.Random(3).sample(values, len(values))
    assert shuffled != values
    assert sharpe(shuffled) == pytest.approx(sharpe(values))


def test_mean_return_test_detects_a_real_edge() -> None:
    result = mean_return_test(noise(0.04), n_samples=2000)
    assert result["p_value"] < 0.01
    assert result["mean_ci95"][0] > 0


def test_mean_return_test_has_the_nominal_false_positive_rate() -> None:
    hits = sum(mean_return_test(noise(0.0, 100, s), n_samples=400)["p_value"] < 0.05 for s in range(300))
    # Binomial(300, 0.05) has mean 15 and deviation 3.8.
    assert 3 <= hits <= 33


def test_multiple_trials_raise_the_p_value() -> None:
    one = mean_return_test(noise(0.015), n_samples=2000)
    many = mean_return_test(noise(0.015), n_samples=2000, n_trials=50)
    assert many["adjusted_p_value"] == pytest.approx(min(1.0, one["p_value"] * 50))


@pytest.mark.parametrize("values", [[], [0.1] * 29, [0.1] * 60])
def test_unsupported_samples_have_no_p_value(values: list[float]) -> None:
    result = mean_return_test(values)
    assert result["status"] == "insufficient_data" and result["p_value"] is None


def test_ratios_are_annualised_only_on_request() -> None:
    values = [0.02, -0.01, 0.03, -0.02]
    assert sharpe(values) == pytest.approx(0.005 / np.std(values, ddof=1))
    assert sharpe(values, 365) == pytest.approx(sharpe(values) * 365 ** 0.5)
    assert sortino(values) == pytest.approx(0.005 / (0.0005 / 4) ** 0.5)
    assert sortino([0.01, 0.02]) is None


def test_value_at_risk_known_answer() -> None:
    returns = [-0.10, -0.08, -0.06, -0.04, -0.02] + [0.01] * 95
    assert value_at_risk(returns) == (pytest.approx(0.02), pytest.approx(0.06))
    assert value_at_risk(returns[:50]) is None


# ── Execution of the backtest ───────────────────────────────────────────

def test_fills_pay_the_ask_and_receive_the_bid() -> None:
    row = {"best_bid": "0.40", "best_ask": "0.44"}
    fill = partial(StrategyBacktestRunner(db=None)._fill_price, tick=D("0.01"))
    assert fill(row, D("0.42"), "BUY_YES", True) == (D("0.44"), True)
    assert fill(row, D("0.42"), "BUY_YES", False) == (D("0.40"), True)
    assert fill(row, D("0.42"), "BUY_NO", True) == (D("0.60"), True)
    assert fill(row, D("0.42"), "BUY_NO", False) == (D("0.56"), True)
    # Without quotes each side is one tick worse than the mid.
    assert fill(None, D("0.42"), "BUY_YES", True) == (D("0.43"), False)
    assert fill(None, D("0.42"), "BUY_YES", False) == (D("0.41"), False)
    assert fill(None, D("0.42"), "BUY_NO", True) == (D("0.59"), False)
    assert fill(None, D("0.42"), "BUY_NO", False) == (D("0.57"), False)


def test_round_trip_loses_the_spread_and_both_fees() -> None:
    runner = StrategyBacktestRunner(db=None, params={"fee_rate": D("0.05")})
    size = D("100")
    cost = size * D("0.44") + runner._fee(size, D("0.44"))
    trade = TradeRecord(market_id="m", token_id="t", side="BUY_YES", price=D("0.44"), size=size, usdc_amount=cost)
    # 44 + 1.232 paid, 40 - 1.2 received.
    assert runner._trade_pnl(trade, D("0.40")) == D("-6.43")


def market(token: str = "yes") -> TrackedMarket:
    tracked = TrackedMarket(market=MarketInfo(id="m", condition_id="c", question="<b>Q</b>", category="x"))
    tracked.tokens = [
        TokenInfo(token_id="yes", market_id="m", outcome="Yes"), TokenInfo(token_id="no", market_id="m", outcome="No"),
    ]
    tracked.snapshots = {token: OrderBookSnapshot(market_id="m", token_id=token, mid_price=D("0.5"))}
    return tracked


@pytest.mark.parametrize("probability,stake", [("0.70", "100"), ("0.40", None)])
def test_position_size_follows_kelly(probability: str, stake: str | None) -> None:
    runner = StrategyBacktestRunner(
        db=None, params={"fee_rate": D("0"), "kelly_fraction": D("0.25"), "max_position_size_pct": D("50")},
    )
    # Kelly at 0.5: (0.7 - 0.5) / 0.5 = 40%, a quarter of it is 10%.
    trade = runner._execute_trade(
        market(), {"side": "BUY_YES", "probability": D(probability), "ev": D("0.1")}, D("1000"), D("0.5"), D("0.01"),
    )
    assert (trade.usdc_amount if trade else None) == (D(stake) if stake else None)


# ── Provenance and conclusions ──────────────────────────────────────────

async def _database() -> PolymarketDatabase:
    return await PolymarketDatabase.create(":memory:")


def test_synthetic_prices_can_be_refused_and_never_reach_the_holdout() -> None:
    async def run() -> None:
        db = await _database()
        strict = await StrategyBacktestRunner(db=db, allow_synthetic=False).run_backtest([market()])
        assert strict.total_trades == 0
        loose = await StrategyBacktestRunner(db=db, persist_trades=False).run_backtest([market()])
        assert loose.data_source == "synthetic"
        results = await RobustnessAnalyzer().run_all(loose, [market()], db)
        assert results.holdout_status == "insufficient_data"
        await db.close()
    asyncio.run(run())


def render(tmp_path, results: BacktestResults) -> str:
    rr = asyncio.run(RobustnessAnalyzer().run_all(results))
    path = asyncio.run(WhitepaperGenerator().generate(
        [market()], results, robustness_results=rr, output_dir=str(tmp_path),
    ))
    with open(path, encoding="utf-8") as handle:
        return handle.read()


def test_whitepaper_does_not_claim_viability_from_synthetic_data(tmp_path) -> None:
    results = BacktestResults(
        data_source="synthetic", synthetic_trades=200, total_trades=200,
        net_pnl=D("500"), period_returns=noise(0.05), trade_pnls=[D("3")] * 199 + [D("-7.5")],
    )
    text = render(tmp_path, results)
    assert "SYNTHETIC" in text and "Not supported by this evidence" in text
    assert "viable for production" not in text and "confirms the strategy" not in text
    assert "-7.50 USD" in text and "<b>Q</b>" not in text


def test_whitepaper_without_trades_reports_insufficient_data(tmp_path) -> None:
    text = render(tmp_path, BacktestResults())
    assert "Insufficient data" in text and "at least 30 required" in text


def test_document_significance_needs_thirty_outcomes() -> None:
    assert significance_test([D("1"), D("2")] * 14)["p_value"] is None
    lucky = significance_test([D("1"), D("-0.5")] * 40, n_samples=1000)
    assert lucky["significant"] and lucky["observations"] == 80


def test_document_verdict_requires_significance() -> None:
    metrics = {"sharpe_ratio": D("3"), "win_rate": D("0.9"), "net_pnl": D("100"), "total_trades": 40}
    generator = DocumentGenerator()
    assert generator._determine_verdict(metrics, True)[1] == "validated"
    assert generator._determine_verdict(metrics, False)[1] != "validated"


def test_idle_days_lower_the_daily_sharpe() -> None:
    def trades(days: list[str]) -> list[dict]:
        rows = []
        for index, day in enumerate(days):
            for side, price, hour in (("BUY", "0.40", "10"), ("SELL", f"0.4{index + 1}", "11")):
                rows.append({
                    "timestamp": f"2026-01-{day}T{hour}:00:00", "asset_id": f"a{index}", "market_id": "m",
                    "side": side, "price": price, "size": "10", "success": True,
                })
        return rows
    busy = compute_metrics(trades(["01", "02", "03"]))["sharpe_ratio"]
    idle = compute_metrics(trades(["01", "11", "21"]))["sharpe_ratio"]
    assert 0 < idle < busy


# ── Monte Carlo ─────────────────────────────────────────────────────────

@pytest.mark.parametrize("price", [0.1, 0.5, 0.9])
def test_simulation_without_drift_keeps_the_market_price(price: float) -> None:
    mean, deviation, _ = MonteCarloSimulator._run_simulation_vectorized(
        float(np.log(price / (1 - price))), 0.0, 2.0, 0.5, 20_000, 7,
    )
    assert abs(mean - price) < 4 * deviation / 20_000 ** 0.5 + 0.002


def test_volatility_is_measured_on_log_odds() -> None:
    prices = [D("0.90"), D("0.92")] * 6
    step = abs(np.log(0.92 / 0.08) - np.log(0.90 / 0.10))
    returns = [step, -step] * 5 + [step]
    expected = min(float(np.std(returns)) * (365 * 24) ** 0.5, 5.0)
    assert float(MonteCarloSimulator._estimate_volatility(prices)) == pytest.approx(expected)


# ── One probability for the side, the edge and the size ─────────────────

def believe(price: str, first: str, bid_depth: str = "0", ask_depth: str = "0"):
    runner = StrategyBacktestRunner(db=None, params={"min_edge": D("0.01")})
    book = OrderBookSnapshot(
        market_id="m", token_id="yes", mid_price=D(price), bid_depth_5=D(bid_depth), ask_depth_5=D(ask_depth),
    )
    return runner, runner._generate_signal(D(price), D(first), market(), snapshot=book, include_sentiment=False)


@pytest.mark.parametrize("price,first,side,probability", [
    # (0.40 * price + 0.30 * first) / 0.70: the book has no opinion, reversion believes in the first price.
    ("0.05", "0.12", "BUY_YES", "0.08"), ("0.90", "0.76", "BUY_NO", "0.84"),
])
def test_the_probability_is_that_of_the_contract_not_of_the_next_move(price, first, side, probability) -> None:
    _, signal = believe(price, first)
    assert signal["side"] == side
    assert signal["probability"] == D(probability)
    assert signal["ev"] == D(probability) - D(price)


def test_a_cheap_contract_without_opinion_is_not_bought() -> None:
    # It used to be sized as if it paid out half of the times.
    assert believe("0.05", "0.05")[1] is None
    runner, signal = believe("0.05", "0.12")
    # Kelly: (0.08 - 0.05 - 0.05 * 0.05 * 0.95) / (1 - 0.052375) / 4 = 0.73 % of the balance.
    trade = runner._execute_trade(market(), signal, D("10000"), D("0.05"), D("0.01"))
    assert trade.usdc_amount == D("72.88")


def test_the_book_moves_the_probability_from_the_price() -> None:
    _, signal = believe("0.20", "0.20", bid_depth="90", ask_depth="10")
    # Imbalance 0.8 adds 0.12 to one component of weight 0.40 out of 0.70.
    assert signal["side"] == "BUY_YES"
    assert float(signal["probability"]) == pytest.approx(0.20 + 0.12 * 0.4 / 0.7)
