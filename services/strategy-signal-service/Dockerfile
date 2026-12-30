FROM python:3.13-slim
WORKDIR /app
RUN useradd --create-home --uid 10001 signal
COPY requirements.txt .
# Install the app's packages, then remove the install tools. pip carries its own copies of
# msgpack and urllib3, and setuptools/ensurepip ship with the base image; the running service
# needs none of them, so taking them out removes their CVEs from the image (Trivy gate).
RUN pip install --no-cache-dir -r requirements.txt \
 && pip uninstall -y setuptools wheel || true \
 && python -m pip uninstall -y pip \
 && rm -rf /usr/local/lib/python3.13/ensurepip /root/.cache
COPY app ./app
# Durable signal + decision history (SQLite). Mount a volume here to keep it across containers.
RUN mkdir -p /app/data && chown signal:signal /app/data
ENV SIGNAL_DB_PATH=/app/data/ledgerbull-signals.db
VOLUME ["/app/data"]
USER signal
EXPOSE 8084
CMD ["uvicorn", "app.main:app_factory", "--factory", "--host", "0.0.0.0", "--port", "8084"]
