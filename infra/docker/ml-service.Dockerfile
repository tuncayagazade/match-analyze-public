FROM python:3.12-slim

WORKDIR /app

COPY apps/ml-service ./
RUN pip install --no-cache-dir .

EXPOSE 8002
CMD ["uvicorn", "ml_app.main:app", "--host", "0.0.0.0", "--port", "8002"]
