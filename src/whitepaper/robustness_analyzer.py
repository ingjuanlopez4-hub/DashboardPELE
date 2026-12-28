"""
RobustnessAnalyzer — Statistical checks on backtest results.

  1. Block bootstrap test of a positive mean return, with confidence intervals
     and a correction for the number of parameter sets tried.
  2. Block bootstrap bands around the equity curve.
  3. Chronological holdout: the same fixed parameters before and after a date.

``None`` marks a figure the sample cannot support.
"""

import asyncio
import logging
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any, Optional

import numpy as np

from src.analytics.statistics import block_resamples, mean_return_test, value_at_risk
from src.data.market_tracker import TrackedMarket
from src.whitepaper.strategy_runner import BacktestResults, StrategyBacktestRunner

logger = logging.getLogger("robustness_analyzer")


@dataclass
class RobustnessResults:
    """Container for all robustness analysis results."""
    status: str = "insufficient_data"
    observations: int = 0
    p_value: Optional[float] = None
    adjusted_p_value: Optional[float] = None
    n_trials: int = 1
    observed_sharpe: Optional[float] = None
    sharpe_ci95: Optional[tuple[float, float]] = None
    mean_ci95: Optional[tuple[float, float]] = None
    sharpe_null: list[float] = field(default_factory=list)
    value_at_risk_95: Optional[float] = None
    expected_shortfall_95: Optional[float] = None

    mc_upper_95: list[float] = field(default_factory=list)
    mc_lower_95: list[float] = field(default_factory=list)
    mc_upper_99: list[float] = field(default_factory=list)
    mc_lower_99: list[float] = field(default_factory=list)

    holdout_status: str = "insufficient_data"
    holdout_cut: str = ""
    train_sharpe: Optional[float] = None
    test_sharpe: Optional[float] = None
    train_pnl: Optional[Decimal] = None
    test_pnl: Optional[Decimal] = None
    sharpe_drop: Optional[float] = None


class RobustnessAnalyzer:
    """Statistical robustness tests for backtest results."""

    def __init__(self, seed: int = 42) -> None:
        self._seed = seed

    async def run_all(
        self,
        backtest_results: BacktestResults,
        markets: Optional[list[TrackedMarket]] = None,
        db: Any | None = None,
        n_trials: int = 1,
    ) -> RobustnessResults:
        """Run every check over the net return of each trade.

        ``n_trials`` counts the parameter sets evaluated on the same data.
        """
        returns = backtest_results.daily_returns
        test = await asyncio.to_thread(mean_return_test, returns, 10_000, n_trials, self._seed)
        results = RobustnessResults(**{
            key: test[key] for key in (
                "status", "observations", "p_value", "adjusted_p_value", "n_trials",
                "observed_sharpe", "sharpe_ci95", "mean_ci95", "sharpe_null",
            )
        })
        tail = value_at_risk(returns)
        if tail:
            results.value_at_risk_95, results.expected_shortfall_95 = tail

        bands = await self.monte_carlo_equity(backtest_results.equity_curve)
        for name in ("upper_95", "lower_95", "upper_99", "lower_99"):
            setattr(results, f"mc_{name}", bands[name])

        if markets and db is not None:
            for key, value in (await self.chronological_holdout(markets, backtest_results, db)).items():
                setattr(results, key, value)
        return results

    async def monte_carlo_equity(
        self,
        equity_curve: list[Decimal],
        n_simulations: int = 1000,
    ) -> dict[str, Any]:
        """Pointwise bands of bootstrapped equity curves."""
        if len(equity_curve) < 5:
            logger.warning("Too few equity points (%d) for bootstrap bands", len(equity_curve))
            return {"upper_95": [], "lower_95": [], "upper_99": [], "lower_99": []}

        equity = np.array([float(value) for value in equity_curve])
        returns = equity[1:] / equity[:-1] - 1.0
        block = max(1, round(len(returns) ** (1 / 3)))
        current = np.full((n_simulations, 1), equity[0])
        bands = [np.full((4, 1), equity[0])]
        for samples in block_resamples(returns, n_simulations, block, np.random.default_rng(self._seed)):
            curves = current * np.cumprod(1.0 + samples, axis=1)
            current = curves[:, -1:]
            bands.append(np.percentile(curves, [0.5, 2.5, 97.5, 99.5], axis=0))
        low99, low95, high95, high99 = np.hstack(bands)
        return {
            "upper_95": high95.tolist(), "lower_95": low95.tolist(),
            "upper_99": high99.tolist(), "lower_99": low99.tolist(),
        }

    async def chronological_holdout(
        self,
        markets: list[TrackedMarket],
        backtest_results: BacktestResults,
        db: Any,
        train_ratio: float = 0.7,
        min_trades: int = 30,
    ) -> dict[str, Any]:
        """Compare fixed parameters before and after a date, on observed prices.

        A random split of markets, used before, lets both halves share the same
        period and therefore the same news. Synthetic prices are excluded.
        """
        insufficient = {"holdout_status": "insufficient_data"}
        if backtest_results.data_source not in ("historical", "mixed"):
            return insufficient

        async def run(**dates: str) -> BacktestResults:
            runner = StrategyBacktestRunner(
                db=db, params=backtest_results.params_used, allow_synthetic=False, persist_trades=False,
            )
            return await runner.run_backtest(markets, **dates)

        historical = backtest_results if backtest_results.data_source == "historical" else await run()
        observed = sorted(trade.timestamp for trade in historical.trades)
        if len(observed) < 2 * min_trades:
            return insufficient
        cut = observed[int(len(observed) * train_ratio)]
        train = await run(end_date=cut)
        test = await run(start_date=cut)
        if min(train.total_trades, test.total_trades) < min_trades:
            return {**insufficient, "holdout_cut": cut}
        return {
            "holdout_status": "available", "holdout_cut": cut,
            "train_sharpe": train.sharpe_ratio, "test_sharpe": test.sharpe_ratio,
            "train_pnl": train.net_pnl, "test_pnl": test.net_pnl,
            "sharpe_drop": train.sharpe_ratio - test.sharpe_ratio,
        }
