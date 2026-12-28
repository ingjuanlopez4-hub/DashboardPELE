"""Statistics shared by every backtest report.

A Sharpe ratio is reported per observation. It is only annualised when the
caller states how many observations a year the series has, because trades are
not trading days. ``None`` means the sample cannot support the figure.
"""

import math
from collections.abc import Iterator, Sequence
from typing import Any, Optional

import numpy as np

MIN_OBSERVATIONS = 30


def sharpe(returns: Sequence[float], periods_per_year: Optional[float] = None) -> Optional[float]:
    values = np.asarray(returns, dtype=float)
    if len(values) < 2:
        return None
    deviation = float(np.std(values, ddof=1))
    if deviation < 1e-12:
        return None
    return float(np.mean(values)) / deviation * math.sqrt(periods_per_year or 1.0)


def sortino(returns: Sequence[float], periods_per_year: Optional[float] = None) -> Optional[float]:
    """Mean over downside deviation, computed across all observations."""
    values = np.asarray(returns, dtype=float)
    if len(values) < 2:
        return None
    downside = float(np.sqrt(np.mean(np.minimum(values, 0.0) ** 2)))
    if downside < 1e-12:
        return None
    return float(np.mean(values)) / downside * math.sqrt(periods_per_year or 1.0)


def value_at_risk(returns: Sequence[float], level: float = 0.95) -> Optional[tuple[float, float]]:
    """Historical (VaR, expected shortfall) as positive loss fractions."""
    values = np.sort(np.asarray(returns, dtype=float))
    # At least five observations must fall in the tail for it to mean anything.
    tail = int(math.floor(len(values) * (1 - level) + 1e-9))
    if tail < 5:
        return None
    return max(0.0, -float(values[tail - 1])), max(0.0, -float(np.mean(values[:tail])))


def block_resamples(
    values: np.ndarray, n_samples: int, block: int, rng: np.random.Generator, width: int = 1000,
) -> Iterator[np.ndarray]:
    """Circular block bootstrap, which preserves short-range dependence.

    Yields consecutive columns: real histories have too many trades to hold
    every resample in memory.
    """
    n = len(values)
    starts = rng.integers(0, n, size=(n_samples, math.ceil(n / block)))
    for first in range(0, n, width):
        steps = np.arange(first, min(n, first + width))
        yield values[(starts[:, steps // block] + steps % block) % n]


def _resampled_moments(
    values: np.ndarray, n_samples: int, block: int, rng: np.random.Generator,
) -> tuple[np.ndarray, np.ndarray]:
    """Mean and Sharpe of each block resample, from running sums."""
    n = len(values)
    starts = rng.integers(0, n, size=(n_samples, math.ceil(n / block)))
    lengths = np.full(starts.shape[1], block)
    lengths[-1] = n - block * (len(lengths) - 1)
    centre = float(np.mean(values))
    circular = np.concatenate([values, values[:block]]) - centre

    def total(series: np.ndarray) -> np.ndarray:
        running = np.concatenate([[0.0], np.cumsum(series)])
        return np.sum(running[starts + lengths] - running[starts], axis=1)

    means = total(circular) / n
    variance = (total(circular ** 2) - n * means ** 2) / (n - 1)
    # Below this the variance is rounding error of a constant resample.
    varies = variance > 1e-12 * float(np.var(values))
    means = means + centre
    return means, np.divide(means, np.sqrt(np.where(varies, variance, 1.0)), out=np.zeros_like(means), where=varies)


def mean_return_test(
    returns: Sequence[float],
    n_samples: int = 10_000,
    n_trials: int = 1,
    seed: int = 42,
) -> dict[str, Any]:
    """One-sided bootstrap test of H0: the mean return is not positive.

    The series is centred to impose H0 and resampled in blocks. Shuffling the
    order of the trades, as done before, tests nothing: mean and deviation do
    not depend on the order, so every shuffle returns the observed Sharpe.

    ``n_trials`` is the number of parameter sets tried on the same data; the
    adjusted p-value applies a Bonferroni correction for that selection.
    """
    values = np.asarray(returns, dtype=float)
    result: dict[str, Any] = {
        "status": "insufficient_data", "observations": len(values), "observed_sharpe": sharpe(values),
        "p_value": None, "adjusted_p_value": None, "sharpe_null": [], "sharpe_ci95": None, "mean_ci95": None,
        "n_trials": max(1, n_trials), "block_size": None,
    }
    if len(values) < MIN_OBSERVATIONS or result["observed_sharpe"] is None:
        return result

    rng = np.random.default_rng(seed)
    block = max(1, round(len(values) ** (1 / 3)))

    _, null = _resampled_moments(values - np.mean(values), n_samples, block, rng)
    means, sharpes = _resampled_moments(values, n_samples, block, rng)
    p_value = (int(np.sum(null >= result["observed_sharpe"])) + 1) / (n_samples + 1)
    result.update(
        status="available", p_value=p_value, adjusted_p_value=min(1.0, p_value * result["n_trials"]),
        sharpe_null=null.tolist(), block_size=block,
        sharpe_ci95=tuple(float(x) for x in np.percentile(sharpes, [2.5, 97.5])),
        mean_ci95=tuple(float(x) for x in np.percentile(means, [2.5, 97.5])),
    )
    return result
