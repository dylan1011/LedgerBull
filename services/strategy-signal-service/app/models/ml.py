"""ML model: logistic regression that predicts "price is higher `horizon` bars from now".

Training is walk-forward: rows are in time order, the first 80% train and the last 20% are the
holdout. Labels only use bars that already exist, and the last `horizon` rows (no label yet)
are never trained on. The model is used only if its holdout accuracy beats BOTH the
"always predict the training majority" baseline and a coin flip (50%) by a clear margin.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import UTC, datetime

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

from ..features import WARMUP, feature_matrix

MODEL_NAME = "logreg-v1"


@dataclass(frozen=True)
class ModelReport:
    model_version: str
    trained_at: str
    train_rows: int
    holdout_rows: int
    holdout_accuracy: float | None
    baseline_accuracy: float | None
    required_accuracy: float | None
    use_ml: bool
    reason: str

    def to_dict(self) -> dict[str, object]:
        return asdict(self)


def labelled_rows(prices: np.ndarray, horizon: int) -> tuple[np.ndarray, np.ndarray]:
    """Feature rows t in [WARMUP, n - horizon) with label 1 if prices[t + horizon] > prices[t]."""
    prices = np.asarray(prices, dtype=float)
    feats = feature_matrix(prices)
    end = prices.size - horizon
    if end <= WARMUP:
        return np.empty((0, feats.shape[1])), np.empty(0, dtype=int)
    X = feats[WARMUP:end]
    y = (prices[WARMUP + horizon : end + horizon] > prices[WARMUP:end]).astype(int)
    return X, y


class SignalModel:
    def __init__(
        self, horizon: int = 5, min_holdout_rows: int = 20, train_fraction: float = 0.8, margin: float = 0.02
    ) -> None:
        self.horizon = horizon
        self.margin = margin
        self.min_holdout_rows = min_holdout_rows
        self.train_fraction = train_fraction
        self._pipeline: Pipeline | None = None
        self.report: ModelReport | None = None

    def fit(self, prices: np.ndarray, now: datetime | None = None) -> ModelReport:
        trained_at = (now or datetime.now(UTC)).isoformat()
        X, y = labelled_rows(prices, self.horizon)
        split = int(len(y) * self.train_fraction)
        X_tr, y_tr, X_ho, y_ho = X[:split], y[:split], X[split:], y[split:]

        def _report(
            use_ml: bool, reason: str, acc: float | None = None, base: float | None = None, req: float | None = None
        ) -> ModelReport:
            self.report = ModelReport(
                model_version=f"{MODEL_NAME}@{trained_at}",
                trained_at=trained_at,
                train_rows=int(len(y_tr)),
                holdout_rows=int(len(y_ho)),
                holdout_accuracy=None if acc is None else round(acc, 4),
                baseline_accuracy=None if base is None else round(base, 4),
                required_accuracy=None if req is None else round(req, 4),
                use_ml=use_ml,
                reason=reason,
            )
            return self.report

        if len(y_ho) < self.min_holdout_rows:
            self._pipeline = None
            return _report(False, f"not enough history: {len(y_ho)} holdout rows, need {self.min_holdout_rows}")
        if len(np.unique(y_tr)) < 2:
            self._pipeline = None
            return _report(False, "training labels have one class only")

        pipeline = Pipeline([("scale", StandardScaler()), ("logreg", LogisticRegression(max_iter=1000))])
        pipeline.fit(X_tr, y_tr)
        acc = float((pipeline.predict(X_ho) == y_ho).mean())
        majority = int(y_tr.mean() >= 0.5)  # baseline: always predict the training majority
        base = float((y_ho == majority).mean())
        required = max(base, 0.5) + self.margin
        self._pipeline = pipeline
        if acc >= required:
            return _report(True, "ml beats baseline and coin flip on holdout", acc, base, required)
        return _report(False, "ml does not clearly beat baseline and coin flip on holdout", acc, base, required)

    @property
    def ready(self) -> bool:
        return self._pipeline is not None and self.report is not None and self.report.use_ml

    def prob_up(self, row: np.ndarray) -> float:
        if self._pipeline is None:
            raise RuntimeError("model is not trained")
        return float(self._pipeline.predict_proba(row.reshape(1, -1))[0, 1])
