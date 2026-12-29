"""Feature engineering on 1-minute closing prices.

Every feature at bar t uses only prices[0..t]. No look-ahead: tests check that changing
future prices never changes past features.
"""

from __future__ import annotations

import numpy as np

WARMUP = 30  # bars needed before the first full feature row (30-bar volatility window)
FEATURE_NAMES = ("ret_1", "ret_5", "ema_gap", "rsi_14", "vol_30", "z_last")


def ema(values: np.ndarray, span: int) -> np.ndarray:
    """Exponential moving average, seeded with the first value (alpha = 2 / (span + 1))."""
    if span < 1:
        raise ValueError("span must be >= 1")
    values = np.asarray(values, dtype=float)
    out = np.empty_like(values)
    if values.size == 0:
        return out
    alpha = 2.0 / (span + 1.0)
    out[0] = values[0]
    for i in range(1, values.size):
        out[i] = alpha * values[i] + (1.0 - alpha) * out[i - 1]
    return out


def rsi(values: np.ndarray, period: int = 14) -> np.ndarray:
    """Wilder's RSI. NaN until `period` price changes exist. 100 when there are no losses."""
    values = np.asarray(values, dtype=float)
    out = np.full(values.size, np.nan)
    if values.size <= period:
        return out
    delta = np.diff(values)
    gains = np.clip(delta, 0, None)
    losses = np.clip(-delta, 0, None)
    avg_gain = gains[:period].mean()
    avg_loss = losses[:period].mean()

    def _value(gain: float, loss: float) -> float:
        if loss == 0:
            return 100.0 if gain > 0 else 50.0
        return 100.0 - 100.0 / (1.0 + gain / loss)

    out[period] = _value(avg_gain, avg_loss)
    for i in range(period + 1, values.size):
        avg_gain = (avg_gain * (period - 1) + gains[i - 1]) / period
        avg_loss = (avg_loss * (period - 1) + losses[i - 1]) / period
        out[i] = _value(avg_gain, avg_loss)
    return out


def log_returns(values: np.ndarray, lag: int = 1) -> np.ndarray:
    values = np.asarray(values, dtype=float)
    out = np.full(values.size, np.nan)
    if values.size > lag:
        out[lag:] = np.log(values[lag:] / values[:-lag])
    return out


def feature_matrix(prices: np.ndarray) -> np.ndarray:
    """Rows = bars, columns = FEATURE_NAMES. Rows before WARMUP are NaN."""
    prices = np.asarray(prices, dtype=float)
    n = prices.size
    out = np.full((n, len(FEATURE_NAMES)), np.nan)
    if n == 0:
        return out
    r1 = log_returns(prices, 1)
    r5 = log_returns(prices, 5)
    gap = (ema(prices, 8) - ema(prices, 21)) / prices
    r14 = rsi(prices, 14)
    for t in range(WARMUP, n):
        window = r1[t - WARMUP + 1 : t + 1]  # the last 30 one-bar returns, ending at t
        vol = float(np.std(window))
        mean = float(np.mean(window))
        z = 0.0 if vol == 0 else (r1[t] - mean) / vol
        out[t] = (r1[t], r5[t], gap[t], (r14[t] - 50.0) / 50.0, vol, z)
    return out
