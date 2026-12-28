"""Models against the market price: no future, honest uncertainty, no free promotions."""

from decimal import Decimal as D

import numpy as np
import pytest

from scripts import history as cli
from src.analytics.calibration import (
    MARKET, MIN_TRAINING, Observation, brier, calibration_error, calibration_table, compare, compare_ages,
    fit_recalibration, improvement_test, log_loss, observe, rejection_reason, walk_forward,
)
from src.data.database import MarketInfo, PolymarketDatabase, TokenInfo
from src.data.history import to_db_time

DAY = 86_400
START = 1_700_006_400


def at(day: float) -> str:
    return to_db_time(START + day * DAY)


def universe(count: int, true_probability, seed: int = 1, per_day: int = 2) -> list[Observation]:
    """Markets priced at random; they settle 5 days after being observed."""
    rng = np.random.default_rng(seed)
    rows = []
    for number in range(count):
        price = float(rng.uniform(0.05, 0.95))
        day = number // per_day
        payout = float(rng.random() < true_probability(price))
        rows.append(Observation(str(number), at(day), at(day + 5), price, price, price, payout))
    return rows


def test_known_scores() -> None:
    forecast, payout = np.array([0.8, 0.4]), np.array([1.0, 0.0])
    assert brier(forecast, payout) == pytest.approx((0.04 + 0.16) / 2)
    assert log_loss(forecast, payout) == pytest.approx(-(np.log(0.8) + np.log(0.6)) / 2)
    table = calibration_table(np.array([0.11, 0.19, 1.0]), np.array([0.0, 1.0, 1.0]))
    assert [(row["count"], row["observed"]) for row in table] == [(2, 0.5), (1, 1.0)]
    # Two forecasts 0.35 away from the frequency and one exact.
    assert calibration_error(table) == pytest.approx(0.35 * 2 / 3)


def test_an_observation_only_knows_the_past() -> None:
    prices = [(at(0), 0.2), (at(6.5), 0.3), (at(7), 0.4), (at(7.5), 0.9)]
    found = observe("m", prices, 1.0, at(20), 7)
    assert (found.price, found.first_price, found.week_mean) == (0.4, 0.2, pytest.approx(0.35))
    # Already settled at that moment, or without a recent price.
    assert observe("m", prices, 1.0, at(7), 7) is None
    assert observe("m", prices, 1.0, at(20), 12) is None
    assert observe("m", [], 1.0, at(20), 1) is None


def test_models_learn_only_from_settled_markets() -> None:
    rows = universe(400, lambda p: p)
    scored, forecasts = walk_forward(rows)
    # 100 settled markets are needed: 50 days of two, plus 5 until they settle.
    assert scored[0].at == at(MIN_TRAINING // 2 + 5)
    for item, rate in zip(scored, forecasts["base_rate"]):
        assert rate == pytest.approx(np.mean([row.payout for row in rows if row.settled_at < item.at]))
    # Changing what settles later changes no earlier forecast.
    cut = scored[50].at
    changed = [row if row.settled_at < cut else Observation(**{**row.__dict__, "payout": 1 - row.payout}) for row in rows]
    _, other = walk_forward(changed)
    for name in forecasts:
        assert np.array_equal(forecasts[name][:51], other[name][:51])


def test_recalibration_recovers_a_bias_and_ignores_noise() -> None:
    rng = np.random.default_rng(3)
    prices = rng.uniform(0.05, 0.95, 20_000)
    logit = np.log(prices / (1 - prices))
    biased = rng.random(20_000) < 1 / (1 + np.exp(-(0.3 + 1.4 * logit)))
    assert fit_recalibration(prices, biased.astype(float)) == pytest.approx((0.3, 1.4), abs=0.08)
    assert fit_recalibration(prices[:0], prices[:0]) == (0.0, 1.0)


def test_an_efficient_market_is_not_beaten() -> None:
    rejected = 0
    for seed in range(20):
        report = compare(universe(600, lambda p: p, seed))
        tests = [score["versus_market"] for name, score in report["models"].items() if name != MARKET]
        rejected += any(test["adjusted_p_value"] < 0.05 for test in tests)
    # 5 % expected for the whole family; more than 4 of 20 has a probability under 0.3 %.
    assert rejected <= 4


def test_a_real_bias_is_found() -> None:
    # Prices too close to one half: the true log-odds are 2.5 times larger.
    report = compare_ages({1.0: universe(1500, lambda p: 1 / (1 + ((1 - p) / p) ** 2.5))})
    assert report["1"]["models"]["recalibrated"]["versus_market"]["gain"] > 0.02
    assert rejection_reason(report, "recalibrated") is None
    assert "worse than the market" in rejection_reason(report, "base_rate")


def test_markets_that_settle_together_count_once() -> None:
    gains = np.tile([0.1, -0.05], 200)
    alone = improvement_test(gains, [str(number) for number in range(400)])
    together = improvement_test(gains, [str(number // 10 % 2 + number // 10 * 2) for number in range(400)])
    assert alone["clusters"] == 400 and together["clusters"] == 40
    assert improvement_test(gains, ["one day"] * 400)["p_value"] is None
    blocks = np.repeat(np.tile([0.1, -0.05], 20), 10)
    clustered = improvement_test(blocks, [str(number // 10) for number in range(400)])
    assert clustered["p_value"] > 10 * improvement_test(blocks, [str(number) for number in range(400)])["p_value"]


async def fill(path: str, count: int, wins) -> None:
    db = await PolymarketDatabase.create(path)
    rng = np.random.default_rng(5)
    for number in range(count):
        name, price = str(number), float(rng.uniform(0.1, 0.9))
        await db.upsert_market(MarketInfo(id=name, condition_id=name, question=name, category="", closed=True))
        await db.upsert_token(TokenInfo(token_id=name, market_id=name, outcome="Yes"))
        await db.insert_price_history(name, name, [(at(number + step / 2), D(str(round(price, 3))), 43200) for step in range(6)])
        await db.upsert_settlement(name, name, D(int(wins(price, rng))), at(number + 3))
    await db.close()


async def test_a_champion_needs_evidence_and_can_be_reverted(tmp_path, capsys) -> None:
    path = str(tmp_path / "m.db")

    async def run(*args: str) -> tuple[int, str]:
        code = await cli.main(["--db", path, *args])
        return code, capsys.readouterr().out
    assert (await run("champion"))[1] == "Champion: market\n"
    assert (await run("champion", "--rollback"))[0] == 1
    assert (await run("evaluate"))[0] == 1
    await fill(path, 500, lambda price, _: price > 0.5)
    assert "Rejected" in (await run("champion", "recalibrated"))[1]  # Only the empty evaluation exists.
    code, text = await run("evaluate")
    assert code == 0 and "yes, with: champion recalibrated" in text
    assert "Rejected: worse than the market" in (await run("champion", "base_rate"))[1]
    assert await run("champion", "recalibrated") == (0, "Champion: recalibrated\n")
    assert await run("champion") == (0, "Champion: recalibrated\n")
    assert await run("champion", "--rollback") == (0, "Champion: market\n")
    assert "Rejected: insufficient data" in (await run("champion", "unknown"))[1]
