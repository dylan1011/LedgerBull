FROM python:3.13-slim
WORKDIR /app
RUN useradd --create-home --uid 10001 signal
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app ./app
USER signal
EXPOSE 8084
CMD ["uvicorn", "app.main:app_factory", "--factory", "--host", "0.0.0.0", "--port", "8084"]
