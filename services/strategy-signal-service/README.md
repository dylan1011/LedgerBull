# strategy-signal-service (Phase 6)

Python FastAPI service on port **8084**. It reads recent prices from market-data-service, builds
1-minute bars and features, and scores each symbol with a logistic-regression model (or a
rule-based baseline when the model does not clearly beat it). Signals are information only: this
service never places orders.

Full design: `docs/PROJECT.md` §10a.

```bash
python3 -m venv venv && . venv/bin/activate
pip install -r requirements.txt -r requirements-dev.txt
ruff check . && pytest -q
uvicorn app.main:app_factory --factory --port 8084
curl -s localhost:8084/api/signals/BTC-USD
```

A fresh TimescaleDB needs about 60 minutes of live ticks before signals show `OK`. Until then
they show `UNAVAILABLE` with a reason. That is the fail-closed design.
