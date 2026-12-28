"""Does any simple model forecast better than the market price?

Each resolved market gives one forecast at a fixed age, counted from its first
price: counting back from the resolution would use a date nobody knew. Models
that learn only see markets already settled at the moment of the forecast.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Optional

import numpy as np

# Change it whenever a model is added or computed differently.
MODELS_VERSION = "1"
AGES_DAYS = (1.0, 7.0, 30.0)
MIN_TRAINING = 100
MIN_CLUSTERS = 30
MARKET = "market"
# A price older than this is not the price of that moment.
MAX_STALENESS = timedelta(hours=24)
CLIP = 0.001
SIGNIFICANCE = 0.05


@dataclass(frozen=True)
class Observation:
    """What was known about a market at one moment, and how it ended."""
    market_id: str
    at: str
    settled_at: str
    price: float
    first_price: float
    week_mean: float
    payout: float


def _time(value: str) -> datetime:
    return datetime.strptime(value, "%Y-%m-%d %H:%M:%S")


def observe(
    market_id: str, prices: Sequence[tuple[str, float]], payout: float, settled_at: str, age_days: float,
) -> Optional[Observation]:
    """The market ``age_days`` after its first price, or None if it had ended."""
    if not prices:
        return None
    moment = _time(prices[0][0]) + timedelta(days=age_days)
    if moment >= _time(settled_at):
        return None
    known = [(at, price) for when, price in prices if (at := _time(when)) <= moment]
    if moment - known[-1][0] > MAX_STALENESS:
        return None
    week = [price for at, price in known if at > moment - timedelta(days=7)]
    return Observation(
        market_id, moment.strftime("%Y-%m-%d %H:%M:%S"), settled_at,
        known[-1][1], known[0][1], float(np.mean(week)), payout,
    )


def _logit(p: np.ndarray) -> np.ndarray:
    p = np.clip(p, CLIP, 1 - CLIP)
    return np.log(p / (1 - p))


def fit_recalibration(prices: np.ndarray, payouts: np.ndarray, ridge: float = 1.0) -> tuple[float, float]:
    """Logistic a + b * logit(price), pulled towards a = 0 and b = 1: the market."""
    x = np.column_stack([np.ones(len(prices)), _logit(prices)])
    prior = np.array([0.0, 1.0])
    beta = prior.copy()
    for _ in range(50):
        fitted = 1 / (1 + np.exp(-x @ beta))
        gradient = x.T @ (payouts - fitted) - ridge * (beta - prior)
        hessian = (x * (fitted * (1 - fitted))[:, None]).T @ x + ridge * np.eye(2)
        step = np.linalg.solve(hessian, gradient)
        beta = beta + step
        if np.max(np.abs(step)) < 1e-9:
            break
    return float(beta[0]), float(beta[1])


def walk_forward(observations: Sequence[Observation]) -> tuple[list[Observation], dict[str, np.ndarray]]:
    """Forecasts of every model for the same markets, each from its own past."""
    ordered = sorted(observations, key=lambda item: (item.at, item.market_id))
    settled = np.array([item.settled_at for item in ordered])
    price = np.array([item.price for item in ordered])
    payout = np.array([item.payout for item in ordered])
    scored: list[Observation] = []
    forecasts: dict[str, list[float]] = {name: [] for name in (MARKET, "base_rate", "week_mean", "reversion", "recalibrated")}
    for item in ordered:
        past = settled < item.at
        if past.sum() < MIN_TRAINING:
            continue
        intercept, slope = fit_recalibration(price[past], payout[past])
        scored.append(item)
        forecasts[MARKET].append(item.price)
        forecasts["base_rate"].append(float(payout[past].mean()))
        forecasts["week_mean"].append(item.week_mean)
        # The belief of the backtested strategy, with its weights and no book.
        forecasts["reversion"].append((0.4 * item.price + 0.3 * item.first_price) / 0.7)
        logit = float(_logit(np.array([item.price]))[0])
        forecasts["recalibrated"].append(float(1 / (1 + np.exp(-(intercept + slope * logit)))))
    return scored, {name: np.array(values) for name, values in forecasts.items()}


def brier(forecast: np.ndarray, payout: np.ndarray) -> float:
    return float(np.mean((forecast - payout) ** 2))


def log_loss(forecast: np.ndarray, payout: np.ndarray) -> float:
    p = np.clip(forecast, CLIP, 1 - CLIP)
    return float(-np.mean(payout * np.log(p) + (1 - payout) * np.log(1 - p)))


def calibration_table(forecast: np.ndarray, payout: np.ndarray, bins: int = 10) -> list[dict[str, float]]:
    index = np.minimum((forecast * bins).astype(int), bins - 1)
    return [{
        "from": number / bins, "to": (number + 1) / bins, "count": int(inside.sum()),
        "forecast": float(forecast[inside].mean()), "observed": float(payout[inside].mean()),
    } for number in range(bins) if (inside := index == number).any()]


def calibration_error(table: Sequence[dict[str, float]]) -> float:
    """Mean distance between forecast and frequency, weighted by bin size."""
    total = sum(row["count"] for row in table)
    return sum(row["count"] * abs(row["forecast"] - row["observed"]) for row in table) / total


def improvement_test(
    gains: np.ndarray, clusters: Sequence[str], n_trials: int = 1, n_samples: int = 10_000, seed: int = 42,
) -> dict[str, Any]:
    """One-sided bootstrap of H0: the mean gain over the market is not positive.

    Whole clusters are drawn, because markets that settle together share news.
    """
    names, index = np.unique(np.asarray(clusters), return_inverse=True)
    result: dict[str, Any] = {"clusters": len(names), "gain": None, "ci95": None, "p_value": None, "adjusted_p_value": None}
    if len(names) < MIN_CLUSTERS:
        return result
    sums, sizes = np.bincount(index, weights=gains), np.bincount(index)
    gain = float(gains.mean())
    rng = np.random.default_rng(seed)
    means = np.empty(n_samples)
    for start in range(0, n_samples, 500):
        drawn = rng.integers(0, len(names), size=(min(500, n_samples - start), len(names)))
        means[start:start + len(drawn)] = sums[drawn].sum(axis=1) / sizes[drawn].sum(axis=1)
    result.update(gain=gain, ci95=tuple(float(value) for value in np.percentile(means, [2.5, 97.5])))
    if np.allclose(gains, 0):
        return {**result, "p_value": 1.0, "adjusted_p_value": 1.0}
    # Centred on zero, the resamples are the distribution under H0.
    p_value = (int(np.sum(means - gain >= gain)) + 1) / (n_samples + 1)
    return {**result, "p_value": p_value, "adjusted_p_value": min(1.0, p_value * max(1, n_trials))}


def compare(observations: Sequence[Observation], n_trials: Optional[int] = None) -> dict[str, Any]:
    """Score every model on the same markets, against the market price."""
    scored, forecasts = walk_forward(observations)
    report: dict[str, Any] = {
        "status": "insufficient_data", "available": len(observations), "scored": len(scored), "models": {},
    }
    if not scored:
        return report
    payout = np.array([item.payout for item in scored])
    days = [item.settled_at[:10] for item in scored]
    reference = (forecasts[MARKET] - payout) ** 2
    challengers = len(forecasts) - 1
    for name, forecast in forecasts.items():
        table = calibration_table(forecast, payout)
        report["models"][name] = {
            "brier": brier(forecast, payout), "log_loss": log_loss(forecast, payout),
            "bias": float(np.mean(forecast - payout)), "calibration_error": calibration_error(table), "table": table,
            "versus_market": None if name == MARKET else improvement_test(
                reference - (forecast - payout) ** 2, days, n_trials or challengers,
            ),
        }
    if len(set(days)) >= MIN_CLUSTERS:
        report["status"] = "available"
    report.update(first=scored[0].at, last=scored[-1].at)
    return report


def compare_ages(by_age: dict[float, Sequence[Observation]]) -> dict[str, Any]:
    """One report per age. Every model and age counts as an attempt."""
    trials = 4 * len(by_age)
    return {f"{age:g}": compare(observations, trials) for age, observations in by_age.items()}


def rejection_reason(report: dict[str, Any], model: str) -> Optional[str]:
    """Why a model cannot replace the market price, or None if it can.

    It must be significantly better at some age and significantly worse at none.
    """
    tests = {
        age: result["models"][model]["versus_market"] for age, result in report.items()
        if result["status"] == "available" and result["models"].get(model, {}).get("versus_market")
    }
    if not tests:
        return "insufficient data"
    worse = [age for age, test in tests.items() if test["ci95"][1] < 0]
    if worse:
        return f"worse than the market at {', '.join(worse)} days"
    best = min(test["adjusted_p_value"] for test in tests.values())
    return None if best < SIGNIFICANCE else f"no significant improvement (adjusted p = {best:.4f})"
