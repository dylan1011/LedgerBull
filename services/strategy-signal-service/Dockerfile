FROM python:3.13-slim
WORKDIR /app
RUN useradd --create-home --uid 10001 signal
COPY requirements.txt .
# setuptools ships with the base image; CVE-2025-47273 is fixed in 78.1.1.
RUN pip install --no-cache-dir --upgrade "setuptools>=78.1.1" \
 && pip install --no-cache-dir -r requirements.txt
COPY app ./app
# Durable signal + decision history (SQLite). Mount a volume here to keep it across containers.
RUN mkdir -p /app/data && chown signal:signal /app/data
ENV SIGNAL_DB_PATH=/app/data/ledgerbull-signals.db
VOLUME ["/app/data"]
USER signal
EXPOSE 8084
CMD ["uvicorn", "app.main:app_factory", "--factory", "--host", "0.0.0.0", "--port", "8084"]
