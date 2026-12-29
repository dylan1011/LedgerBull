"""Rule-based baseline: trend (EMA gap vs volatility) and momentum (RSI) mapped to P(up).

Used when the ML model is not trained yet or does not beat the simple baseline on held-out data.
"""

from __future__ import annotations

import math

import numpy as np

from ..features import FEATURE_NAMES

_IDX = {name: i for i, name in enumerate(FEATURE_NAMES)}


def prob_up(row: np.ndarray) -> float:
    gap = float(row[_IDX["ema_gap"]])
    vol = float(row[_IDX["vol_30"]])
    rsi_norm = float(row[_IDX["rsi_14"]])  # -1 .. 1
    trend = 0.0 if vol <= 0 else gap / vol
    score = 0.7 * math.tanh(trend / 3.0) + 0.3 * rsi_norm
    p = 0.5 + 0.5 * score
    return min(1.0, max(0.0, p))
