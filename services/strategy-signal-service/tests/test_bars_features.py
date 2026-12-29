from __future__ import annotations

from datetime import UTC, datetime, timedelta, timezone

import numpy as np
import pytest

from app.bars import to_minute_bars
from app.clients.market_data import Tick
from app.features import FEATURE_NAMES, WARMUP, ema, feature_matrix, log_returns, rsi

T0 = datetime(2026, 12, 28, 12, 0, 0, tzinfo=UTC)


def at(minute: int, second: int = 0) -> datetime:
    return T0 + timedelta(minutes=minute, seconds=second)


# ---------- bars ----------

def test_last_tick_in_minute_wins_and_out_of_order_is_handled():
    ticks = [Tick(at(0, 50), 3.0), Tick(at(0, 10), 1.0), Tick(at(0, 30), 2.0), Tick(at(1, 5), 4.0)]
    bars = to_minute_bars(ticks)
    assert [(b.minute, b.price) for b in bars] == [(at(0), 3.0), (at(1), 4.0)]


def test_duplicate_ticks_do_not_create_extra_bars():
    ticks = [Tick(at(0, 1), 1.0), Tick(at(0, 1), 1.0), Tick(at(1, 1), 2.0)]
    assert len(to_minute_bars(ticks)) == 2


def test_small_gap_is_forward_filled():
    bars = to_minute_bars([Tick(at(0), 1.0), Tick(at(3), 2.0)], max_ffill=2)
    assert [b.price for b in bars] == [1.0, 1.0, 1.0, 2.0]
    assert [b.filled for b in bars] == [False, True, True, False]


def test_big_gap_restarts_the_series():
    bars = to_minute_bars([Tick(at(0), 1.0), Tick(at(1), 1.5), Tick(at(10), 2.0), Tick(at(11), 2.5)], max_ffill=2)
    assert [b.price for b in bars] == [2.0, 2.5]


def test_non_utc_times_are_normalised():
    est = timezone(timedelta(hours=-5))
    bars = to_minute_bars([Tick(datetime(2026, 12, 28, 7, 0, 5, tzinfo=est), 1.0)])
    assert bars[0].minute == T0


def test_empty_input():
    assert to_minute_bars([]) == []


# ---------- features ----------

def test_ema_of_constant_is_constant():
    assert np.allclose(ema(np.full(50, 7.0), 8), 7.0)
    assert np.allclose(ema(np.full(50, 7.0), 21), 7.0)


def test_ema_known_values():
    # alpha = 2 / (3 + 1) = 0.5 -> 1, 1.5, 2.25
    assert np.allclose(ema(np.array([1.0, 2.0, 3.0]), 3), [1.0, 1.5, 2.25])


def test_rsi_hand_worked_example():
    # 15 prices = 14 changes: 7 gains of +2 and 7 losses of -1, alternating.
    prices = [100.0]
    for i in range(14):
        prices.append(prices[-1] + (2.0 if i % 2 == 0 else -1.0))
    out = rsi(np.array(prices), 14)
    # avg gain = 14/14 = 1.0, avg loss = 7/14 = 0.5, RS = 2, RSI = 100 - 100/3 = 66.6667
    assert np.isnan(out[13])
    assert out[14] == pytest.approx(66.6667, abs=1e-3)


def test_rsi_all_gains_is_100():
    assert rsi(np.arange(1.0, 30.0), 14)[-1] == 100.0


def test_log_returns():
    out = log_returns(np.array([100.0, 110.0]), 1)
    assert np.isnan(out[0]) and out[1] == pytest.approx(np.log(1.1))


def test_feature_rows_before_warmup_are_nan_and_after_are_finite():
    feats = feature_matrix(100 + np.cumsum(np.random.default_rng(1).normal(0, 0.1, 80)))
    assert feats.shape == (80, len(FEATURE_NAMES))
    assert np.isnan(feats[:WARMUP]).all()
    assert np.isfinite(feats[WARMUP:]).all()


def test_zscore_flags_a_spike():
    prices = 100 * np.exp(np.cumsum(np.r_[0, np.random.default_rng(3).normal(0, 0.0005, 60)]))
    prices[-1] = prices[-2] * 1.02  # +2% in one bar, far above the usual move
    z = feature_matrix(prices)[-1][FEATURE_NAMES.index("z_last")]
    assert z > 3


def test_no_look_ahead_future_prices_do_not_change_past_features():
    base = 100 + np.cumsum(np.random.default_rng(5).normal(0, 0.2, 120))
    changed = base.copy()
    changed[90:] += 50.0  # rewrite the future
    a, b = feature_matrix(base), feature_matrix(changed)
    assert np.allclose(a[WARMUP:90], b[WARMUP:90])
