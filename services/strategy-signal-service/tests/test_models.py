from __future__ import annotations

import numpy as np

from app.features import WARMUP
from app.models import baseline
from app.models.ml import SignalModel, labelled_rows

from .conftest import momentum_series, noise_series


def test_labels_use_only_existing_future_bars():
    prices = np.arange(1.0, 101.0)  # always rising
    X, y = labelled_rows(prices, horizon=5)
    assert len(X) == len(y) == 100 - 5 - WARMUP
    assert y.all()


def test_labels_drop_the_last_horizon_rows():
    prices = np.arange(1.0, 101.0)
    _, y5 = labelled_rows(prices, 5)
    _, y1 = labelled_rows(prices, 1)
    assert len(y1) - len(y5) == 4


def test_ml_beats_baseline_on_learnable_momentum_series():
    model = SignalModel(horizon=5)
    report = model.fit(momentum_series(1440))
    assert report.use_ml, report
    assert report.holdout_accuracy >= report.required_accuracy > max(report.baseline_accuracy, 0.5)
    assert model.ready


def test_falls_back_to_baseline_on_pure_noise():
    model = SignalModel(horizon=5)
    report = model.fit(noise_series(1440))
    assert not report.use_ml, report
    assert not model.ready


def test_noise_model_near_coin_flip_is_not_used_even_if_it_beats_a_bad_baseline():
    # Regression: on noise the majority baseline can be below 50%; a ~49% model must still be refused.
    for seed in range(5):
        report = SignalModel(horizon=5).fit(noise_series(1440, seed=seed))
        assert not report.use_ml or report.holdout_accuracy >= 0.52, report


def test_short_history_is_refused():
    report = SignalModel(horizon=5).fit(momentum_series(80))
    assert not report.use_ml and "not enough history" in report.reason


def test_single_class_training_is_refused():
    report = SignalModel(horizon=5).fit(np.arange(1.0, 500.0))
    assert not report.use_ml and "one class" in report.reason


def test_prob_up_is_a_probability():
    model = SignalModel(horizon=5)
    prices = momentum_series(1440)
    model.fit(prices)
    X, _ = labelled_rows(prices, 5)
    for row in X[-50:]:
        assert 0.0 <= model.prob_up(row) <= 1.0
        assert 0.0 <= baseline.prob_up(row) <= 1.0


def test_baseline_direction():
    up = np.array([0.0, 0.0, 0.002, 0.5, 0.001, 0.0])   # ema_gap > 0, rsi high
    down = np.array([0.0, 0.0, -0.002, -0.5, 0.001, 0.0])
    assert baseline.prob_up(up) > 0.5 > baseline.prob_up(down)
