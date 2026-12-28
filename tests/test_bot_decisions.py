"""What the bot buys, how much of it and at what price, computed by hand."""

import asyncio
import time
from decimal import Decimal as D

import pytest

from ejecucion import EjecutorOrdenes
from estrategia import AssetState, BookSnapshot, MotorEstrategia
from src.config.live_settings import dynamic_taker_fee
from src.execution.maker_policy import MakerPolicy
from src.strategy.monte_carlo import MonteCarloSimulator
from src.strategy.signal_weights import SignalWeightsManager


def opinion(probability: str, direction: str) -> dict:
    return {"probability": D(probability), "direction": direction, "signal": direction, "confidence": D("1"), "score": D("0.5")}


def motor(bid: str | None, ask: str | None, **options) -> MotorEstrategia:
    engine = MotorEstrategia(asyncio.Queue(), asyncio.Queue(), {"min_consensus": 1, "win_rate_threshold": D("0")}, **options)
    asset = AssetState("1", D("0.01"))
    asset.last_price = D("0.40")
    if bid:
        asset.update_bid(D(bid), D("100"))
    if ask:
        asset.update_ask(D(ask), D("100"))
    engine._assets["1"] = asset
    engine._market_meta["m"] = {"asset_ids": ["1", "2"]}
    return engine


def believes(engine: MotorEstrategia, monkeypatch, probability: str) -> None:
    async def external(asset_id: str) -> dict:
        price = engine._current_probability(engine._assets[asset_id])
        return opinion(probability, "UP" if D(probability) > price else "DOWN")
    monkeypatch.setattr(engine, "compute_external_signal", external)


# ── Direction and price ─────────────────────────────────────────────────

async def test_buying_pays_the_ask_and_the_fee(monkeypatch) -> None:
    engine = motor("0.39", "0.41")
    believes(engine, monkeypatch, "0.50")
    signal = await engine._compute_signal("1")
    # 0.41 + 0.05 * 0.41 * 0.59 = 0.4221; edge 0.0779; Kelly 0.0779 / 0.5779 / 4 > 3 %.
    assert (signal["asset_id"], signal["side"], signal["price"]) == ("1", "BUY_YES", D("0.41"))
    assert signal["ev"] == D("0.0779")
    assert signal["balance_fraction"] == D("0.03")


async def test_betting_against_buys_the_other_token_at_its_own_price(monkeypatch) -> None:
    engine = motor("0.39", "0.41")
    believes(engine, monkeypatch, "0.30")
    signal = await engine._compute_signal("1")
    # The other token is offered at 1 - 0.39 and wins with probability 0.70.
    assert (signal["asset_id"], signal["side"], signal["price"], signal["best_bid"]) == ("2", "BUY_NO", D("0.61"), D("0.59"))
    assert signal["probability"] == D("0.70")
    assert signal["ev"] == D("0.0781")  # 0.70 - 0.61 - 0.0119


async def test_no_signal_without_a_book_or_without_the_other_token(monkeypatch) -> None:
    for bid, ask in ((None, None), ("0.39", None), (None, "0.41")):
        engine = motor(bid, ask)
        believes(engine, monkeypatch, "0.90")
        assert await engine._compute_signal("1") is None
    engine = motor("0.39", "0.41")
    engine._market_meta.clear()
    believes(engine, monkeypatch, "0.10")
    assert await engine._compute_signal("1") is None


async def test_an_edge_that_only_exists_at_the_mid_price_is_rejected(monkeypatch) -> None:
    engine = motor("0.30", "0.50")  # mid 0.40, believed 0.50
    believes(engine, monkeypatch, "0.50")
    assert await engine._compute_signal("1") is None


@pytest.mark.parametrize("weights", [None, SignalWeightsManager()])
@pytest.mark.parametrize("bid,ask", [("0.09", "0.11"), ("0.29", "0.31"), ("0.49", "0.51"), ("0.89", "0.91")])
async def test_without_information_the_bot_abstains(weights, bid, ask) -> None:
    engine = motor(bid, ask, weights_manager=weights)
    for _ in range(5):
        engine._assets["1"]._last_snapshot_time = 0
        assert await engine._compute_signal("1") is None
    # A quiet book used to vote "down" with full confidence.
    assert engine.compute_wick_signal("1")["score"] == D("0.5")
    assert engine.fetch_news("1") == []


# ── Combination of sources ──────────────────────────────────────────────

def test_the_edge_is_measured_against_the_price_and_keeps_its_sign() -> None:
    manager = SignalWeightsManager(initial_weights={"long_term": {"wick": 0.5, "external": 0.5}})
    quiet = {"direction": "NEUTRAL", "score": D("0.5"), "probability": D("0.5"), "confidence": D("0")}
    # Neutral sources agree with the market instead of pulling the price to 0.5.
    assert manager.compute_weighted_signal({"wick": quiet, "external": quiet}, "long_term", D("0.10"))["ev"] == 0
    assert manager.compute_weighted_signal({}, "long_term", D("0.10"))["composite_score"] == D("0.10")
    low = manager.compute_weighted_signal({"wick": quiet, "external": opinion("0.60", "DOWN")}, "long_term", D("0.80"))
    assert (low["composite_score"], low["ev"], low["direction"]) == (D("0.700"), D("-0.100"), "DOWN")


def test_buying_no_and_selling_yes_agree() -> None:
    manager = SignalWeightsManager()
    votes = {"wick": {"direction": "BUY_NO"}, "external": {"direction": "SELL_YES"}}
    assert manager.check_consensus(votes, "long_term")[0]
    assert not manager.check_consensus({**votes, "external": {"direction": "BUY_YES"}}, "long_term")[0]


def test_a_withdrawn_wall_votes_for_its_own_side() -> None:
    def score(side: str) -> D:
        engine = motor("0.39", "0.41")
        sizes = ["100"] * 4 + ["5000", "0"]
        for size in sizes:
            bids, asks = ([(D("0.39"), D(size if side == name else "100"))] for name in ("bids", "asks"))
            engine._assets["1"].snapshots.append(BookSnapshot(bids, asks, time.time()))
        return engine.compute_wick_signal("1")["score"]
    assert score("asks") > D("0.5") > score("bids")
    assert score("asks") + score("bids") == 1


async def test_the_simulation_never_votes() -> None:
    simulator = MonteCarloSimulator(n_paths=20, max_workers=1)
    for number in range(5):
        result = await simulator.simulate(D("0.40"), volatility=D("5"), days_to_expiry=D("300"), asset_id=str(number))
        assert (result["probability"], result["ev"]) == (D("0.40"), 0)
        assert result["details"]["std_p"] > 0


# ── Orders ──────────────────────────────────────────────────────────────

def test_fee_matches_the_published_formula() -> None:
    assert [dynamic_taker_fee(D(p)) for p in ("0.10", "0.50", "0.90", "1.5")] == [D("0.0045"), D("0.0125"), D("0.0045"), 0]


@pytest.mark.parametrize("side,given,taken,price", [(0, "makerAmount", "takerAmount", D("0.51")), (1, "takerAmount", "makerAmount", D("0.54"))])
async def test_a_limit_order_keeps_its_contracts_and_its_price(side, given, taken, price) -> None:
    sent = []

    async def place(order: dict) -> dict:
        sent.append(order)
        return {"success": False}
    order = {"side": side, taken: 100_000_000, given: 52_000_000}
    await MakerPolicy(place_limit_order_cb=place).execute_maker_order(order, D("0.50"), D("0.55"))
    assert sent[0][taken] == 100_000_000
    assert D(sent[0][given]) / sent[0][taken] == price


async def test_the_share_of_the_balance_becomes_contracts(tmp_path, monkeypatch) -> None:
    log: asyncio.Queue = asyncio.Queue()
    executor = EjecutorOrdenes(asyncio.Queue(), dry_run=True, execution_log_queue=log, db_path=str(tmp_path / "bot.db"))
    built = []
    original = executor._build_order_payload
    monkeypatch.setattr(executor, "_build_order_payload", lambda signal: built.append(original(signal)[0]) or original(signal))
    signal = {
        "asset_id": "2", "side": "BUY_NO", "price": D("0.61"), "best_bid": D("0.59"), "best_ask": D("0.61"),
        "probability": D("0.70"), "current_price": D("0.60"), "ev": D("0.0781"), "balance_fraction": D("0.03"), "tick_size": D("0.01"),
    }
    await executor._place_order_from_signal(signal, bypass_filters=True)
    # 3 % of the 10,000 simulated USDC at 0.61.
    assert (await log.get())["size"] == "491.80"
    assert (built[0]["tokenId"], built[0]["takerAmount"], built[0]["makerAmount"]) == (2, 491_800_000, 299_998_000)
    await executor._place_order_from_signal({**signal, "balance_fraction": "0"}, bypass_filters=True)
    assert (await log.get())["error"] == "no_size"
    assert len(built) == 1
    await executor._circuit_breaker.stop()


async def test_exposure_belongs_to_its_market_and_failed_orders_leave_none(tmp_path, monkeypatch) -> None:
    executor = EjecutorOrdenes(asyncio.Queue(), dry_run=True, db_path=str(tmp_path / "bot.db"))
    breaker = executor._circuit_breaker
    try:
        signal = {
            "asset_id": "1", "side": "BUY_YES", "price": D("0.50"), "best_bid": D("0.49"), "best_ask": D("0.50"),
            "probability": D("0.70"), "current_price": D("0.50"), "ev": D("0.1875"), "balance_fraction": D("0.08"), "tick_size": D("0.01"),
        }
        await executor._place_order_from_signal(signal, bypass_filters=True)
        # 8 % of 10,000: another 8 % fits in a different market, not in the same one (limit 10 %).
        assert await breaker.get_exposure_by_market("1") == 800
        assert await breaker.get_exposure_by_market("2") == 0
        assert await breaker.check_exposure_per_market("2", D("800")) is None
        assert "exceeded" in await breaker.check_exposure_per_market("1", D("800"))

        async def fails(*_args, **_options) -> dict:
            return {"status": "rejected", "error": "no"}
        monkeypatch.setattr(executor._maker_policy, "execute_maker_order", fails)
        await executor._place_order_from_signal({**signal, "asset_id": "2"}, bypass_filters=True)
        assert await breaker.get_exposure_by_market("2") == 0
        assert await breaker.get_total_exposure() == 800
    finally:
        # An open database would keep the interpreter alive after a failure.
        await breaker.stop()
