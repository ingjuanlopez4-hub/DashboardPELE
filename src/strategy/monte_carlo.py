"""
MonteCarloSimulator — Optimized Monte Carlo simulation using numpy vectorization
and ProcessPoolExecutor for CPU-bound computation.

PERFORMANCE OPTIMIZATIONS:
  - numpy vectorization: 50-100x faster than Python loops
  - ProcessPoolExecutor: runs simulations off the event loop
  - 1,000 paths (reduced from 10,000) for speed
  - float internally, Decimal only at the boundary
  - Disabled for short-term markets (≤7 days)

All monetary values use Decimal in the trading path; float used ONLY in
internal simulation loops for performance.
"""

import asyncio
import logging
import math
import time
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any

import numpy as np

from src.config.optimization_settings import LOCAL_OPTIMIZATION_CONFIG

logger = logging.getLogger(__name__)

DEFAULT_VOLATILITY = Decimal("0.50")
DEFAULT_DAYS_TO_EXPIRY = Decimal("7")
DEFAULT_PATHS_LONG_TERM = 1000       # Reduced from 10000
MIN_VOL_HISTORY = 5
UPDATE_INTERVAL_MINUTES = 60         # Re-run once per hour for long-term
SHORT_TERM_DAYS_THRESHOLD = 7        # Days below this = short-term (disable MC)


class MonteCarloSimulator:
    """Monte Carlo price simulator with numpy vectorization + ProcessPoolExecutor.

    Performance: ~50-100ms per simulation (vs 5-10s with Decimal loops).
    Disabled for short-duration markets (≤7 days) — uses external signal instead.

    Parameters
    ----------
    n_paths : int
        Number of simulation paths for long-term markets (default 1000).
    update_interval_minutes : int
        Minimum interval between re-runs (default 60).
    max_workers : int
        Number of ProcessPoolExecutor workers (default 2).
    """

    def __init__(
        self,
        n_paths: int = DEFAULT_PATHS_LONG_TERM,
        update_interval_minutes: int = UPDATE_INTERVAL_MINUTES,
        max_workers: int | None = None,
    ) -> None:
        self.n_paths = n_paths
        self._update_interval_s = update_interval_minutes * 60
        self._last_run_time: dict[str, float] = {}

        # ProcessPoolExecutor for CPU-bound Monte Carlo
        if max_workers is None:
            mc_cfg = LOCAL_OPTIMIZATION_CONFIG.get("monte_carlo", {})
            max_workers = mc_cfg.get("max_workers", 2)
        self._executor = ProcessPoolExecutor(max_workers=max_workers)
        self._executor_initialized = True
        logger.info(
            "MonteCarloSimulator: n_paths=%d max_workers=%d",
            n_paths, max_workers,
        )

    def is_short_term(self, days_to_expiry: Decimal | None) -> bool:
        if days_to_expiry is None:
            return False
        return float(days_to_expiry) <= SHORT_TERM_DAYS_THRESHOLD

    def should_update(self, asset_id: str) -> bool:
        last = self._last_run_time.get(asset_id, 0.0)
        return (time.time() - last) >= self._update_interval_s

    async def simulate(
        self,
        current_price: Decimal,
        volatility: Decimal | None = None,
        days_to_expiry: Decimal | None = None,
        tick_size: Decimal = Decimal("0.01"),
        price_history: list[Decimal] | None = None,
        spread: Decimal | None = None,
        mid_price: Decimal | None = None,
        asset_id: str = "",
    ) -> dict[str, Any]:
        """Run Monte Carlo simulation with numpy vectorization and offloaded CPU.

        Performance optimizations:
          - float conversion at boundary; Decimal only at exit
          - ProcessPoolExecutor.run_in_executor for CPU-bound work
          - numpy vectorized random walks (no Python loops)
          - Short-term markets skipped instantly
          - Throttled to 1x/hour for long-term markets
        """
        # Check if this is a short-term market where MC is disabled
        if days_to_expiry is not None and self.is_short_term(days_to_expiry):
            return {
                "score": current_price,
                "probability": current_price,
                "ev": Decimal("0"),
                "details": {
                    "disabled": True,
                    "reason": "short_term_market",
                    "days_to_expiry": str(days_to_expiry),
                    "threshold_days": SHORT_TERM_DAYS_THRESHOLD,
                },
            }

        # Throttle: only update once per hour per asset
        if not self.should_update(asset_id):
            return {
                "score": current_price,
                "probability": current_price,
                "ev": Decimal("0"),
                "details": {
                    "throttled": True,
                    "reason": "update_interval_not_elapsed",
                    "next_update_in_s": int(self._update_interval_s - (time.time() - self._last_run_time.get(asset_id, 0))),
                },
            }

        if current_price <= 0 or current_price >= 1:
            return {
                "score": current_price,
                "probability": current_price,
                "ev": Decimal("0"),
                "details": {"reason": "price_boundary"},
            }

        if volatility is None:
            volatility = self._estimate_volatility(
                price_history or [],
                spread,
                mid_price,
            )

        if days_to_expiry is None:
            days_to_expiry = DEFAULT_DAYS_TO_EXPIRY

        T = float(days_to_expiry) / 365.0
        if T <= 0:
            T = 1.0 / 365.0

        lo0 = self._logit(current_price)
        mu = 0.0
        sigma_f = float(volatility)

        try:
            loop = asyncio.get_running_loop()
            mean_p, std_p, p5 = await loop.run_in_executor(
                self._executor,
                self._run_simulation_vectorized,
                lo0, mu, sigma_f, T, self.n_paths, int(time.time()),
            )
        except Exception:
            logger.exception("Monte Carlo simulation failed")
            return {
                "score": current_price,
                "probability": current_price,
                "ev": Decimal("0"),
                "details": {"error": "simulation_failed"},
            }

        # Mark this asset as updated now
        self._last_run_time[asset_id] = time.time()

        logger.info(
            "MC simulation complete: asset=%s paths=%d days=%.1f sigma=%.2f mean=%.4f",
            asset_id[:8] if asset_id else "?", self.n_paths,
            float(days_to_expiry), sigma_f, mean_p,
        )

        # The paths keep the market price on average by construction, so the
        # distance between their mean and the price is sampling noise. It used
        # to vote for a direction; the simulation only measures dispersion.
        return {
            "score": current_price,
            "probability": current_price,
            "ev": Decimal("0"),
            "details": {
                "mean_p": round(mean_p, 6),
                "sigma": str(volatility),
                "days_to_expiry": str(days_to_expiry),
                "T_years": round(T, 6),
                "std_p": round(std_p, 6),
                "p5": round(p5, 6),
                "n_paths": self.n_paths,
                "disabled": False,
            },
        }

    @staticmethod
    def _run_simulation_vectorized(
        lo0: float,
        mu: float,
        sigma: float,
        T: float,
        n_paths: int,
        seed: int,
    ) -> tuple[float, float, float]:
        """Run the log-odds simulation, vectorised across paths.

        Runs in a separate process via ProcessPoolExecutor to avoid
        blocking the event loop.

        Parameters
        ----------
        lo0 : float
            Log-odds of initial price.
        mu : float
            Drift term (annualized).
        sigma : float
            Annualized volatility.
        T : float
            Time horizon in years.
        n_paths : int
            Number of simulation paths.
        seed : int
            Random seed for reproducibility.

        Returns
        -------
        tuple[float, float, float]
            (mean_price, std_price, percentile_5).
        """
        rng = np.random.default_rng(seed)
        n_steps = 200  # Fixed number of time steps
        dt = T / n_steps

        Z = rng.standard_normal((n_steps, n_paths))
        variance = sigma * sigma * dt
        vol = math.sqrt(variance)

        # The Ito term (p - 1/2) * sigma^2 keeps the price a martingale when
        # mu = 0. The former -sigma^2/2, correct for log-prices but not for
        # log-odds, pushed every contract towards NO and produced a fake edge.
        lo_T = np.full(n_paths, lo0)
        for shocks in Z:
            p = 1.0 / (1.0 + np.exp(-np.clip(lo_T, -700.0, 700.0)))
            lo_T += mu * dt + (p - 0.5) * variance + vol * shocks
        lo_T_clipped = np.clip(lo_T, -700.0, 700.0)
        p_T = 1.0 / (1.0 + np.exp(-lo_T_clipped))
        p_T = np.clip(p_T, 1e-12, 1.0 - 1e-12)

        mean_p = float(np.mean(p_T))
        std_p = float(np.std(p_T, ddof=1))
        p5 = float(np.percentile(p_T, 5))
        return mean_p, std_p, p5

    @staticmethod
    def _run_simulation(
        lo0: float,
        mu: float,
        sigma: float,
        dt: float,
        n_paths: int,
    ) -> tuple[float, float, float]:
        """Legacy single-step simulation (kept for compatibility).

        For new code, use _run_simulation_vectorized instead.
        """
        rng = np.random.default_rng()
        z = rng.standard_normal(n_paths)
        p0 = 1.0 / (1.0 + math.exp(-min(max(lo0, -700), 700)))
        lo_T = lo0 + (mu + (p0 - 0.5) * sigma * sigma) * dt + sigma * math.sqrt(dt) * z
        lo_T_clipped = np.clip(lo_T, -700, 700)
        p_T = 1.0 / (1.0 + np.exp(-lo_T_clipped))
        p_T = np.clip(p_T, 1e-12, 1 - 1e-12)
        mean_p = float(np.mean(p_T))
        std_p = float(np.std(p_T))
        p5 = float(np.percentile(p_T, 5))
        return mean_p, std_p, p5

    @staticmethod
    def _estimate_volatility(
        price_history: list[Decimal],
        spread: Decimal | None = None,
        mid_price: Decimal | None = None,
    ) -> Decimal:
        """Estimate volatility from price history and/or spread."""
        vols: list[float] = []

        if len(price_history) >= 10:
            prices_f = [float(p) for p in price_history]
            # The simulation moves log-odds, so its volatility is measured there.
            log_odds = [math.log(p / (1 - p)) for p in prices_f if 0 < p < 1]
            log_rets = [after - before for before, after in zip(log_odds, log_odds[1:])]
            if len(log_rets) >= MIN_VOL_HISTORY:
                hist_vol = float(np.std(log_rets)) * math.sqrt(365 * 24)
                vols.append(min(hist_vol, 5.0))

        if spread is not None and mid_price is not None and mid_price > 0:
            spread_pct = float(spread / mid_price)
            spread_vol = spread_pct * math.sqrt(365 * 24)
            vols.append(min(spread_vol, 5.0))

        if not vols:
            return DEFAULT_VOLATILITY

        return Decimal(str(float(np.mean(vols))))

    @staticmethod
    def _logit(p: Decimal) -> float:
        p_f = min(max(float(p), 1e-12), 1 - 1e-12)
        return math.log(p_f / (1 - p_f))

    @staticmethod
    def days_to_expiry(
        end_date_str: str | None,
        default_days: Decimal = DEFAULT_DAYS_TO_EXPIRY,
    ) -> Decimal:
        """Compute days until market resolution from ISO date string."""
        if not end_date_str:
            return default_days
        try:
            end = datetime.fromisoformat(end_date_str.replace("Z", "+00:00"))
            remaining = (end - datetime.now(timezone.utc)).total_seconds()
            return max(Decimal(str(remaining / 86400)), Decimal("0.001"))
        except (ValueError, TypeError):
            return default_days
