"""
StrategyBacktestRunner — Executes the Wick-Fishing + FinBERT + Monte Carlo
strategy over selected markets, generating a complete backtest with
simulated trades, PnL, equity curve, and performance metrics.

Signal generation:
  1. Wick-Fishing: detects order book manipulation patterns (large bids/asks
     that suddenly disappear, creating price wicks).
  2. FinBERT: real sentiment analysis from news articles (fetched per market).
  3. Monte Carlo: simulates 10,000 price trajectories to compute EV.

All monetary and probability values use Decimal.
"""

import asyncio
import heapq
import logging
import random
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_CEILING, ROUND_DOWN, ROUND_HALF_EVEN
from typing import Any, Optional, Sequence

import numpy as np

from src.analytics.statistics import sharpe, sortino
from src.data.database import OrderBookSnapshot, PolymarketDatabase, TradeRecord
from src.data.market_tracker import TrackedMarket
from src.strategy.finbert_sentiment import FinBERTSentimentAnalyzer
from src.strategy.news_fetcher import NewsFetcher

logger = logging.getLogger("strategy_runner")

# ── Strategy defaults ───────────────────────────────────────────────────

DEFAULT_PARAMS: dict[str, Any] = {
    "min_edge": Decimal("0.05"),
    "kelly_fraction": Decimal("0.25"),
    "max_position_size_pct": Decimal("3.0"),
    # Same limit as the decision engine of the web application.
    "max_total_exposure_pct": Decimal("50"),
    "w_wick": Decimal("0.40"),
    "w_sentiment": Decimal("0.30"),
    "w_montecarlo": Decimal("0.30"),
    # Taker fee = shares * rate * price * (1 - price). Historical fee schedules
    # are not stored, so this is an ASSUMPTION applied to entry and exit.
    "fee_rate": Decimal("0.05"),
    # Cost of crossing when a price has no recorded bid and ask, also ASSUMED.
    # In 435 live books (2026-12-28) the median spread was one tick, and two
    # ticks covered 90% of those quoted in cents.
    "assumed_half_spread_ticks": Decimal("1"),
    "initial_balance": Decimal("10000"),
}

# Smaller orders are not simulated.
MIN_ORDER = Decimal("1")


@dataclass
class Opportunity:
    """A trade the strategy would open, before knowing how much money there is."""
    tm: TrackedMarket
    signal: dict[str, Any]
    entry_time: str
    exit_time: str
    entry_price: Decimal
    exit_price: Decimal
    quoted: bool
    historical: bool
    settled: bool


@dataclass
class MarketReplay:
    data_source: str = "none"
    historical_points: int = 0
    opportunities: list[Opportunity] = field(default_factory=list)


@dataclass
class BacktestResults:
    market_id: str = ""
    market_question: str = ""
    initial_balance: Decimal = Decimal("10000")
    final_balance: Decimal = Decimal("10000")
    net_pnl: Decimal = Decimal("0")
    total_return_pct: Decimal = Decimal("0")
    sharpe_ratio: float = 0.0
    sortino_ratio: float = 0.0
    calmar_ratio: float = 0.0
    max_drawdown_pct: Decimal = Decimal("0")
    win_rate: float = 0.0
    profit_factor: float = 0.0
    total_trades: int = 0
    winning_trades: int = 0
    losing_trades: int = 0
    trades: list[TradeRecord] = field(default_factory=list)
    equity_curve: list[Decimal] = field(default_factory=list)
    # Return of the portfolio each time positions close.
    period_returns: list[float] = field(default_factory=list)
    timestamps: list[str] = field(default_factory=list)
    trade_pnls: list[Decimal] = field(default_factory=list)
    historical_points: int = 0
    # none | historical | synthetic | mixed. Counts below give the composition.
    data_source: str = "none"
    historical_trades: int = 0
    synthetic_trades: int = 0
    # Trades filled at the mid price because the snapshot had no bid/ask.
    mid_price_fills: int = 0
    # Trades held to the final payout of the market.
    settled_trades: int = 0
    markets_traded: int = 0
    max_open_positions: int = 0
    peak_exposure_pct: Decimal = Decimal("0")
    # Orders that did not fit in the shared capital, and those left under the minimum.
    reduced_trades: int = 0
    skipped_trades: int = 0
    params_used: dict[str, Any] = field(default_factory=dict)

    def summary_dict(self) -> dict[str, Any]:
        return {
            "market_id": self.market_id,
            "market_question": self.market_question,
            "initial_balance": str(self.initial_balance),
            "final_balance": str(self.final_balance),
            "net_pnl": str(self.net_pnl),
            "total_return_pct": str(self.total_return_pct),
            "sharpe_ratio": round(self.sharpe_ratio, 4),
            "sortino_ratio": round(self.sortino_ratio, 4),
            "calmar_ratio": round(self.calmar_ratio, 4),
            "max_drawdown_pct": str(self.max_drawdown_pct),
            "win_rate": round(self.win_rate, 4),
            "profit_factor": round(self.profit_factor, 4),
            "total_trades": self.total_trades,
            "winning_trades": self.winning_trades,
            "losing_trades": self.losing_trades,
            "historical_points": self.historical_points,
            "data_source": self.data_source,
            "historical_trades": self.historical_trades,
            "synthetic_trades": self.synthetic_trades,
            "mid_price_fills": self.mid_price_fills,
            "settled_trades": self.settled_trades,
            "markets_traded": self.markets_traded,
            "max_open_positions": self.max_open_positions,
            "peak_exposure_pct": str(self.peak_exposure_pct),
            "reduced_trades": self.reduced_trades,
            "skipped_trades": self.skipped_trades,
            "sharpe_basis": "per_closing_time",
        }


class StrategyBacktestRunner:
    """Runs the Wick-Fishing + FinBERT + Monte Carlo strategy backtest.

    Parameters
    ----------
    db : PolymarketDatabase
        Database instance for persisting trades.
    params : dict, optional
        Strategy parameter overrides.
    sentiment_analyzer : FinBERTSentimentAnalyzer, optional
        FinBERT sentiment analyzer. If omitted, simulated sentiment is used.
    news_fetcher : NewsFetcher, optional
        News fetcher for fetching articles per market. If omitted, no real news is fetched.
    sentiment_concurrency : int
        Maximum number of markets to process news+sentiment for in parallel.
    allow_synthetic : bool
        Simulate random prices for markets without history. Results are then
        labelled ``synthetic`` or ``mixed``.
    persist_trades : bool
        Store the trades. Sweeps and holdouts disable it so that their runs do
        not mix with the main backtest.
    """

    def __init__(
        self,
        db: PolymarketDatabase,
        params: Optional[dict[str, Any]] = None,
        sentiment_analyzer: Optional[FinBERTSentimentAnalyzer] = None,
        news_fetcher: Optional[NewsFetcher] = None,
        sentiment_concurrency: int = 5,
        allow_synthetic: bool = True,
        persist_trades: bool = True,
    ) -> None:
        self._db = db
        self._allow_synthetic = allow_synthetic
        self._persist_trades = persist_trades
        self._params = {**DEFAULT_PARAMS, **(params or {})}
        self._rng = random.Random(42)
        self._sentiment_analyzer = sentiment_analyzer
        self._news_fetcher = news_fetcher
        self._sentiment_concurrency = sentiment_concurrency
        self._sentiment_cache: dict[str, Optional[dict[str, Any]]] = {}

    async def run_backtest(
        self,
        markets: list[TrackedMarket],
        start_date: str = "",
        end_date: str = "",
    ) -> BacktestResults:
        """Run one portfolio over all the given markets at once.

        Replays persisted token prices chronologically. Markets without enough
        history retain a clearly identified synthetic fallback.

        Parameters
        ----------
        markets : list[TrackedMarket]
            Markets to backtest over.
        start_date : str
            ISO start date (optional, for filtering).
        end_date : str
            ISO end date (optional, for filtering).

        Returns
        -------
        BacktestResults
            Aggregated backtest results across all markets.
        """
        logger.info("Running backtest on %d markets with params: %s", len(markets), self._params)

        # ── Phase 1: Pre-fetch news and analyze sentiment in parallel ──
        await self._prefetch_sentiment(markets)

        # ── Phase 2: signals of each market, then one portfolio over time ──
        result = self.simulate([
            await self.replay_market(tm, start_date=start_date, end_date=end_date) for tm in markets
        ])
        if self._persist_trades:
            await self._db.insert_trades_bulk(result.trades)
        logger.info("Backtest complete: PnL=%s, Sharpe=%.2f, WinRate=%.1f%%",
                     result.net_pnl, result.sharpe_ratio, result.win_rate * 100)
        return result

    def simulate(self, replays: list["MarketReplay"], start_date: str = "", end_date: str = "") -> BacktestResults:
        """Trade every market at once from a single balance.

        Orders of the same instant share the free cash in proportion to their
        size, so the order in which markets are listed changes nothing. Open
        positions are valued at cost: each one closes at the next price of its
        market, so there is no newer price while it is open.
        """
        initial = self._params["initial_balance"]
        result = BacktestResults(
            market_id="__aggregated__", market_question="Aggregated Backtest",
            initial_balance=initial, params_used=dict(self._params),
        )
        sources = {replay.data_source for replay in replays if replay.data_source != "none"}
        result.data_source = sources.pop() if len(sources) == 1 else "mixed" if sources else "none"
        result.historical_points = sum(replay.historical_points for replay in replays)

        by_time: dict[str, list[Opportunity]] = {}
        for replay in replays:
            for item in replay.opportunities:
                if (not start_date or item.entry_time >= start_date) and (not end_date or item.exit_time <= end_date):
                    by_time.setdefault(item.entry_time, []).append(item)

        cash, invested = initial, Decimal("0")
        open_positions: list[tuple[str, int, Opportunity, TradeRecord]] = []
        opened = 0
        equity_curve = [initial]
        timestamps = [min(by_time, default="")]
        traded: set[str] = set()
        max_exposure = self._params["max_total_exposure_pct"] / Decimal("100")

        def close_until(moment: Optional[str]) -> None:
            nonlocal cash, invested
            while open_positions and (moment is None or open_positions[0][0] <= moment):
                exit_time = open_positions[0][0]
                while open_positions and open_positions[0][0] == exit_time:
                    _, _, item, trade = heapq.heappop(open_positions)
                    pnl = self._trade_pnl(trade, item.exit_price, settled=item.settled)
                    cash += trade.usdc_amount + pnl
                    invested -= trade.usdc_amount
                    result.trades.append(trade)
                    result.trade_pnls.append(pnl)
                    result.mid_price_fills += not item.quoted
                    result.settled_trades += item.settled
                    if item.historical:
                        result.historical_trades += 1
                    else:
                        result.synthetic_trades += 1
                equity_curve.append(cash + invested)
                timestamps.append(exit_time)

        for moment in sorted(by_time):
            close_until(moment)
            equity = cash + invested
            orders = []
            for item in sorted(by_time[moment], key=lambda item: item.tm.market.id):
                trade = self._execute_trade(item.tm, item.signal, equity, item.entry_price, item.tm.market.tick_size)
                if trade is not None:
                    orders.append((item, trade))
            wanted = sum((trade.usdc_amount for _, trade in orders), Decimal("0"))
            room = max(Decimal("0"), min(cash, equity * max_exposure - invested))
            for item, trade in orders:
                if wanted > room:
                    amount = (trade.usdc_amount * room / wanted).quantize(Decimal("0.01"), rounding=ROUND_DOWN)
                    result.reduced_trades += 1
                    if amount < MIN_ORDER:
                        result.skipped_trades += 1
                        continue
                    trade.size = trade.size * amount / trade.usdc_amount
                    trade.usdc_amount = amount
                trade.timestamp = moment
                cash -= trade.usdc_amount
                invested += trade.usdc_amount
                traded.add(item.tm.market.id)
                heapq.heappush(open_positions, (item.exit_time, opened, item, trade))
                opened += 1
            result.max_open_positions = max(result.max_open_positions, len(open_positions))
            result.peak_exposure_pct = max(result.peak_exposure_pct, invested / equity * 100 if equity > 0 else Decimal("0"))
        close_until(None)

        result.markets_traded = len(traded)
        result.peak_exposure_pct = result.peak_exposure_pct.quantize(Decimal("0.01"))
        self._summarise(result, equity_curve, timestamps)
        return result

    @staticmethod
    def _summarise(result: BacktestResults, equity_curve: list[Decimal], timestamps: list[str]) -> None:
        result.total_trades = len(result.trades)
        result.equity_curve, result.timestamps = equity_curve, timestamps
        result.final_balance = equity_curve[-1]
        result.net_pnl = result.final_balance - result.initial_balance
        result.total_return_pct = (result.net_pnl / result.initial_balance * Decimal("100")).quantize(Decimal("0.01"))
        if not result.trades:
            return
        result.winning_trades = sum(pnl > 0 for pnl in result.trade_pnls)
        result.losing_trades = result.total_trades - result.winning_trades
        result.win_rate = result.winning_trades / result.total_trades
        gross_profit = sum(pnl for pnl in result.trade_pnls if pnl > 0)
        gross_loss = -sum(pnl for pnl in result.trade_pnls if pnl < 0)
        result.profit_factor = float(gross_profit / gross_loss) if gross_loss > 0 else float("inf")

        # One return each time positions close. Trades that close together are
        # not independent observations. Not annualised: the spacing varies.
        equity = np.array([float(value) for value in equity_curve])
        returns = (equity[1:] / equity[:-1] - 1.0).tolist()
        result.period_returns = returns
        result.sharpe_ratio = sharpe(returns) or 0.0
        result.sortino_ratio = sortino(returns) or 0.0
        peaks = np.maximum.accumulate(equity)
        result.max_drawdown_pct = Decimal(str(float(np.max((peaks - equity) / peaks)) * 100)).quantize(Decimal("0.01"))
        if result.max_drawdown_pct > 0:
            # Total return over drawdown; the period is not annualised.
            result.calmar_ratio = float(result.total_return_pct / result.max_drawdown_pct)

    async def _prefetch_sentiment(self, markets: list[TrackedMarket]) -> None:
        """Fetch news and compute sentiment for all markets in parallel.

        Uses asyncio.gather with a concurrency limiter to avoid saturating
        news APIs. Results are stored in self._sentiment_cache.
        """
        news_fetcher = self._news_fetcher
        analyzer = self._sentiment_analyzer
        if not news_fetcher or not analyzer:
            logger.info("Sentiment analyzer or news fetcher not configured — skipping real sentiment")
            return

        logger.info("Prefetching sentiment for %d markets (concurrency=%d)...",
                     len(markets), self._sentiment_concurrency)
        sem = asyncio.Semaphore(self._sentiment_concurrency)

        async def _process(tm: TrackedMarket) -> tuple[str, Optional[dict[str, Any]]]:
            async with sem:
                if not getattr(analyzer, "sentiment_available", True):
                    logger.debug("Sentiment analyzer unavailable for market %s — using neutral", tm.market.id)
                    return tm.market.id, None

                news_texts = await news_fetcher.fetch_for_market(
                    market_question=tm.market.question,
                    market_tags=tm.market.tags,
                    market_category=tm.market.category,
                )

                if not news_texts:
                    logger.debug("No news for market %s — using neutral sentiment", tm.market.id)
                    return tm.market.id, None

                try:
                    results = await analyzer.analyze_batch(news_texts)
                except Exception as e:
                    logger.error("Sentiment analysis failed for market %s: %s", tm.market.id, e)
                    return tm.market.id, None

                logger.info(
                    "Market %s: fetched %d articles, analyzed %d sentiment results",
                    tm.market.id, len(news_texts), len(results),
                )

                high_conf = [
                    r for r in results
                    if r.confidence >= analyzer.confidence_threshold
                ]

                if not high_conf:
                    logger.info(
                        "Market %s: no high-confidence sentiment results — using neutral",
                        tm.market.id,
                    )
                    return tm.market.id, None

                total_weight = sum(r.confidence for r in high_conf)
                implied_prob = sum(
                    r.implied_probability * r.confidence for r in high_conf
                ) / total_weight
                avg_confidence = total_weight / Decimal(str(len(high_conf)))

                logger.info(
                    "Market %s: %d high-confidence articles, aggregate implied_prob=%s, confidence=%s",
                    tm.market.id, len(high_conf), implied_prob, avg_confidence,
                )

                data: dict[str, Any] = {
                    "implied_probability": implied_prob,
                    "confidence": avg_confidence,
                    "num_articles": len(high_conf),
                }
                return tm.market.id, data

        tasks = [_process(tm) for tm in markets]
        gathered: list[Any] = await asyncio.gather(*tasks, return_exceptions=True)

        for i, tm in enumerate(markets):
            mid = tm.market.id
            if isinstance(gathered[i], BaseException):
                logger.error("Sentiment processing failed for market %s: %s", mid, gathered[i])
                self._sentiment_cache[mid] = None
            else:
                _, data = gathered[i]
                self._sentiment_cache[mid] = data

        cached_count = sum(1 for v in self._sentiment_cache.values() if v is not None)
        logger.info("Sentiment prefetch complete: %d/%d markets have real sentiment data",
                     cached_count, len(markets))

    async def replay_market(self, tm: TrackedMarket, start_date: str = "", end_date: str = "") -> "MarketReplay":
        """Signals of one market, each made only with the prices before it."""
        result = MarketReplay()
        # Seeded by market so that its signals do not depend on the others.
        self._rng = random.Random(f"42:{tm.market.id}")

        snap = next(iter(tm.snapshots.values())) if tm.snapshots else None
        if snap is None or snap.mid_price <= 0:
            snap = self._make_fallback_snapshot(tm)
            if snap is None:
                logger.debug("Skipping market %s — no price data available", tm.market.question[:40])
                return result
            logger.info("Using fallback snapshot for market %s (mid=%s)", tm.market.question[:40], snap.mid_price)

        token_id = self._history_token_id(tm, snap)
        history = await self._db.get_token_price_history(
            token_id,
            limit=10_000,
            start_date=start_date,
            end_date=end_date,
        ) if token_id else []

        if len(history) >= 2:
            price_points = [
                (
                    Decimal(str(row["mid_price"])),
                    str(row["snapshot_time"]),
                    row,
                )
                for row in history
            ]
            result.data_source = "historical"
            result.historical_points = len(price_points)
        elif not self._allow_synthetic:
            return result
        else:
            result.data_source = "synthetic"
            n_steps = self._rng.randint(20, 100)
            price = snap.mid_price
            # Hourly steps that end now, to share a clock with other markets.
            now = datetime.now(timezone.utc)
            price_points = []
            for step in range(n_steps + 1):
                at = (now - timedelta(hours=n_steps - step)).strftime("%Y-%m-%d %H:%M:%S")
                price_points.append((price, at, None))
                price = self._simulate_price_step(price, tm.market.tick_size, snap.spread_pct, tm)

        historical = result.data_source == "historical"
        mid = price_points[0][0]
        tick = tm.market.tick_size
        # At step i the signal sees only prices before i.
        past = np.array([float(mid), *(float(point[0]) for point in price_points)])
        # Whatever is bought at the last price of a resolved market is paid out.
        settlement = await self._db.get_settlement(token_id) if historical else None
        if settlement and (settlement[1] < price_points[-1][1] or (end_date and settlement[1] > end_date)):
            settlement = None

        for step, (price, timestamp, row) in enumerate(price_points):
            last = step == len(price_points) - 1
            if last and settlement is None:
                break
            signal = self._generate_signal(
                price,
                mid,
                tm,
                price_history=past[:step + 1],
                snapshot=self._snapshot_from_history_row(row) if row else None,
                include_sentiment=not historical,
            )
            if signal is None:
                continue
            side = signal["side"]
            entry, entry_quoted = self._fill_price(row, price, side, opening=True, tick=tick)
            if last:
                payout, exit_time = settlement
                exit_price, exit_quoted = (Decimal("1") - payout if side == "BUY_NO" else payout), True
            else:
                next_price, exit_time, next_row = price_points[step + 1]
                exit_price, exit_quoted = self._fill_price(next_row, next_price, side, opening=False, tick=tick)
            result.opportunities.append(Opportunity(
                tm=tm, signal=signal, entry_time=timestamp, exit_time=exit_time, entry_price=entry,
                exit_price=exit_price, quoted=entry_quoted and exit_quoted, historical=historical, settled=last,
            ))
        return result

    @staticmethod
    def _history_token_id(tm: TrackedMarket, snap: OrderBookSnapshot) -> str:
        for token in tm.tokens:
            if token.outcome.upper() == "YES" and token.token_id:
                return token.token_id
        return snap.token_id or (tm.tokens[0].token_id if tm.tokens else "")

    @staticmethod
    def _snapshot_from_history_row(row: dict[str, Any]) -> OrderBookSnapshot:
        def decimal_value(key: str) -> Decimal:
            return Decimal(str(row.get(key) or "0"))

        return OrderBookSnapshot(
            market_id=str(row["market_id"]),
            token_id=str(row["token_id"]),
            best_bid=decimal_value("best_bid"),
            best_ask=decimal_value("best_ask"),
            mid_price=decimal_value("mid_price"),
            spread_pct=decimal_value("spread_pct"),
            depth_2pct=decimal_value("depth_2pct"),
            bid_depth_5=decimal_value("bid_depth_5"),
            ask_depth_5=decimal_value("ask_depth_5"),
        )

    def _fill_price(
        self, row: dict[str, Any] | None, mid: Decimal, side: str, opening: bool, tick: Decimal
    ) -> tuple[Decimal, bool]:
        """Price of the purchased outcome and whether it was a real quote.

        Rows quote the YES token: buying pays the ask and selling receives the
        bid; NO mirrors them. Without a quote the mid worsened by
        the assumed half spread is used, and reported.
        """
        def quote(key: str) -> Decimal | None:
            value = Decimal(str((row or {}).get(key) or "0"))
            return value if 0 < value < 1 else None

        is_no = side == "BUY_NO"
        price = quote("best_bid" if opening == is_no else "best_ask")
        quoted = price is not None
        if price is None:
            half_spread = self._params["assumed_half_spread_ticks"] * tick
            price = mid + (half_spread if opening != is_no else -half_spread)
            price = min(max(price, Decimal("0.001")), Decimal("0.999"))
        return (Decimal("1") - price if is_no else price), quoted

    def _fee(self, shares: Decimal, price: Decimal) -> Decimal:
        return shares * self._params["fee_rate"] * price * (Decimal("1") - price)

    def _trade_pnl(self, trade: TradeRecord, exit_price: Decimal, settled: bool = False) -> Decimal:
        # The final payout is collected, not sold: it pays no fee.
        exit_fee = Decimal("0") if settled else self._fee(trade.size, exit_price)
        proceeds = trade.size * exit_price - exit_fee
        return (proceeds - trade.usdc_amount).quantize(Decimal("0.01"), rounding=ROUND_HALF_EVEN)

    def _make_fallback_snapshot(self, tm: TrackedMarket) -> Optional[OrderBookSnapshot]:
        yes_price = None
        for token in tm.tokens:
            if token.outcome.upper() == "YES" and token.price > 0:
                yes_price = token.price
                break
        if yes_price is None:
            for token in tm.tokens:
                if token.price > 0:
                    yes_price = token.price
                    break
        if yes_price is None:
            return None

        spread = Decimal("0.02")
        half_spread = spread / Decimal("2")
        return OrderBookSnapshot(
            market_id=tm.market.id,
            token_id=tm.tokens[0].token_id if tm.tokens else "",
            best_bid=round(yes_price * (Decimal("1") - half_spread), 6),
            best_ask=round(yes_price * (Decimal("1") + half_spread), 6),
            mid_price=yes_price,
            spread_pct=spread,
            depth_2pct=yes_price * Decimal("1000"),
            bid_depth_5=yes_price * Decimal("500"),
            ask_depth_5=yes_price * Decimal("500"),
        )

    def _simulate_price_step(
        self, price: Decimal, tick: Decimal, spread: Decimal, tm: TrackedMarket
    ) -> Decimal:
        """Simulate a single price movement step with mean-reverting
        random walk and occasional wick-fishing manipulation."""
        mu = 0.0
        sigma = 0.02

        snap = next(iter(tm.snapshots.values())) if tm.snapshots else None
        if snap:
            wick_prob = 0.05
            if self._rng.random() < wick_prob:
                sigma *= 3
                if self._rng.random() < 0.5:
                    sigma *= -1

        ret = self._rng.gauss(mu, sigma)
        new_price = price * (Decimal("1") + Decimal(str(round(ret, 6))))
        new_price = new_price.quantize(tick, rounding=ROUND_HALF_EVEN)
        return max(tick, min(Decimal("1"), new_price))

    def _generate_signal(
        self,
        current_price: Decimal,
        mid_price: Decimal,
        tm: TrackedMarket,
        price_history: Optional[Sequence[Decimal] | np.ndarray] = None,
        snapshot: Optional[OrderBookSnapshot] = None,
        include_sentiment: bool = True,
    ) -> Optional[dict[str, Any]]:
        """Generate a trading signal using the three strategy components.

        The sentiment weight is dynamically adjusted by the confidence of the
        sentiment signal. When sentiment confidence is low (no news, neutral),
        its effective weight drops so it does not bias the decision.
        Returns None if no signal, or a dict with signal details.
        """
        snap = snapshot or (next(iter(tm.snapshots.values())) if tm.snapshots else None)

        wick_signal = self._wick_fishing_signal(snap, current_price)
        sentiment_signal = self._sentiment_signal(tm) if include_sentiment else {
            "ev": Decimal("0"),
            "probability": Decimal("0.5"),
            "signal": "neutral",
            "confidence": Decimal("0"),
        }
        mc_signal = self._monte_carlo_signal(
            current_price, mid_price, tm, price_history=price_history
        )

        w_wick = self._params["w_wick"]
        w_sent = self._params["w_sentiment"]
        w_mc = self._params["w_montecarlo"]

        # Adjust sentiment weight by its confidence — low confidence → low influence
        sent_confidence = sentiment_signal.get("confidence", Decimal("0.5"))
        w_sent_effective = w_sent * sent_confidence
        w_wick_effective = w_wick
        w_mc_effective = w_mc

        combined_ev = (
            w_wick_effective * Decimal(str(wick_signal.get("ev", 0)))
            + w_sent_effective * Decimal(str(sentiment_signal.get("ev", 0)))
            + w_mc_effective * Decimal(str(mc_signal.get("ev", 0)))
        )

        total_w = w_wick_effective + w_sent_effective + w_mc_effective
        if total_w > 0:
            combined_ev /= total_w

        combined_prob = (
            w_wick_effective * Decimal(str(wick_signal.get("probability", 0.5)))
            + w_sent_effective * Decimal(str(sentiment_signal.get("probability", 0.5)))
            + w_mc_effective * Decimal(str(mc_signal.get("probability", 0.5)))
        ) / total_w if total_w > 0 else Decimal("0.5")

        if abs(combined_ev) < self._params["min_edge"]:
            return None

        side = "BUY_YES" if combined_ev > 0 else "BUY_NO"

        return {
            "side": side,
            "ev": combined_ev,
            "probability": combined_prob,
            "win_rate": abs(float(combined_ev)) * 100,
            "signal_source": "combined",
            "wick_details": wick_signal,
            "sentiment_details": sentiment_signal,
            "mc_details": mc_signal,
        }

    def _wick_fishing_signal(
        self, snap: Any, current_price: Decimal
    ) -> dict[str, Any]:
        """Detect wick-fishing patterns in the order book.

        A wick-fishing pattern is characterized by a large bid or ask that
        suddenly disappears, creating a sharp price movement. We detect
        this by looking for large imbalance between bid and ask depth.
        """
        if snap is None:
            return {"ev": 0.0, "probability": 0.5, "signal": "none"}

        bid_depth = float(snap.bid_depth_5)
        ask_depth = float(snap.ask_depth_5)
        total_depth = bid_depth + ask_depth

        if total_depth < 0.01:
            return {"ev": 0.0, "probability": 0.5, "signal": "none"}

        imbalance = (bid_depth - ask_depth) / total_depth
        threshold = 0.3

        if abs(imbalance) > threshold:
            ev = imbalance * 0.5
            # Probability of YES: below one half when the book is bearish.
            prob = 0.5 + imbalance * 0.15
            direction = "bullish" if imbalance > 0 else "bearish"
            return {
                "ev": round(ev, 4),
                "probability": round(prob, 4),
                "signal": f"wick_{direction}",
                "imbalance": round(imbalance, 4),
            }

        return {"ev": 0.0, "probability": 0.5, "signal": "none"}

    def _sentiment_signal(self, tm: TrackedMarket) -> dict[str, Any]:
        """Compute sentiment signal from pre-fetched FinBERT analysis.

        Uses the cached sentiment data obtained during the prefetch phase.
        If no real data is available (no news, low confidence, or analyzer
        not configured), returns a neutral signal with low confidence so
        that the sentiment component does not bias the combined decision.
        """
        data = self._sentiment_cache.get(tm.market.id)

        if data is not None:
            implied_prob = data["implied_probability"]
            confidence = data["confidence"]
            ev = implied_prob - Decimal("0.5")
            direction = "positive" if ev > 0 else "negative" if ev < 0 else "neutral"

            logger.debug(
                "Sentiment signal for %s: prob=%s confidence=%s articles=%d",
                tm.market.id, implied_prob, confidence, data["num_articles"],
            )

            return {
                "ev": ev,
                "probability": implied_prob,
                "signal": direction,
                "sentiment_score": implied_prob,
                "confidence": confidence,
                "num_articles": data["num_articles"],
            }

        # Neutral signal with low confidence — won't bias the combined signal
        return {
            "ev": Decimal("0"),
            "probability": Decimal("0.5"),
            "signal": "neutral",
            "sentiment_score": Decimal("0.5"),
            "confidence": Decimal("0.1"),
            "num_articles": 0,
        }

    def _monte_carlo_signal(
        self,
        current_price: Decimal,
        initial_mid_price: Decimal,
        tm: TrackedMarket,
        price_history: Optional[Sequence[Decimal] | np.ndarray] = None,
    ) -> dict[str, Any]:
        """Estimate EV by comparing current price to initial fair value.

        When the current simulated price deviates from the initial mid price
        (fair value), the difference represents a mean-reversion edge.
        Monte Carlo simulations estimate the probability of reversion.
        """
        n_simulations = 10000
        history = np.asarray([] if price_history is None else price_history, dtype=float)
        if len(history) >= 10:
            prices = history[history > 0]
            returns = np.diff(np.log(prices))
            sigma = float(np.std(returns)) if len(returns) >= 5 else 0.05
            sigma = min(max(sigma, 0.001), 0.50)
        else:
            sigma = 0.05

        mid = float(current_price)
        fair = float(initial_mid_price)

        rng = np.random.default_rng(self._rng.randrange(2**32))
        # Only the end of the path matters and its logarithm is normal.
        final_prices = mid * np.exp(-0.5 * sigma * sigma + sigma * rng.standard_normal(n_simulations))
        final_prices = np.clip(final_prices, 0.001, 0.999)

        prob_up = float(np.mean(final_prices > mid))
        expected_price = float(np.mean(final_prices))
        mc_ev = (fair - expected_price) / fair if fair > 0 else 0

        mc_probability = Decimal(str(round(prob_up, 4)))
        mc_ev_dec = Decimal(str(round(mc_ev, 4)))

        return {
            "ev": mc_ev_dec,
            "probability": mc_probability,
            "signal": "up" if mc_ev_dec > 0 else "down",
            "n_simulations": n_simulations,
            "expected_price": round(expected_price, 4),
            "history_points": len(history),
            "sigma": round(sigma, 6),
        }

    def _execute_trade(
        self,
        tm: TrackedMarket,
        signal: dict[str, Any],
        balance: Decimal,
        price: Decimal,
        tick: Decimal,
    ) -> Optional[TradeRecord]:
        """Size and fill a simulated trade; `price` is that of the purchased outcome."""
        ev = abs(signal.get("ev", Decimal("0")))
        prob = signal.get("probability", Decimal("0.5"))
        side = signal["side"]

        kelly_fraction = self._params["kelly_fraction"]
        max_pos_pct = self._params["max_position_size_pct"]

        # Orders rest on the tick; rounding up never favours the buyer.
        # Without an assumed spread the caller wants the mid itself.
        step = tick if self._params["assumed_half_spread_ticks"] > 0 else Decimal("0.000001")
        executed_price = price.quantize(step, rounding=ROUND_CEILING)
        if not 0 < executed_price < 1:
            return None
        # Cost of a contract paying 1, so full Kelly is (p - cost) / (1 - cost).
        cost = executed_price + self._fee(Decimal("1"), executed_price)
        win_probability = Decimal("1") - prob if side == "BUY_NO" else prob
        if cost >= 1 or win_probability <= cost:
            return None
        kelly_pct = (win_probability - cost) / (Decimal("1") - cost) * kelly_fraction * Decimal("100")
        position_size = (balance * min(max_pos_pct, kelly_pct) / Decimal("100")).quantize(
            Decimal("0.01"), rounding=ROUND_HALF_EVEN
        )

        if position_size < MIN_ORDER:
            return None

        shares = position_size / cost

        token_id = ""
        for token in tm.tokens:
            if side == "BUY_YES" and token.outcome.upper() == "YES":
                token_id = token.token_id
                break
            if side == "BUY_NO" and token.outcome.upper() == "NO":
                token_id = token.token_id
                break

        trade = TradeRecord(
            market_id=tm.market.id,
            token_id=token_id or "unknown",
            side=side,
            price=executed_price,
            size=shares,
            usdc_amount=position_size,
            fee_pct=(self._fee(shares, executed_price) / position_size * Decimal("100")).quantize(Decimal("0.0001")),
            signal_source=signal.get("signal_source", "combined"),
            probability=prob,
            ev=ev,
            win_rate=Decimal(str(signal.get("win_rate", 50))),
        )
        return trade
