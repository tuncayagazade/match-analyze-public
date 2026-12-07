FROM python:3.12-slim

WORKDIR /app

COPY apps/scraper-service ./
RUN pip install --no-cache-dir .

EXPOSE 8001
CMD ["uvicorn", "scraper_app.main:app", "--host", "0.0.0.0", "--port", "8001"]
