from fastapi import FastAPI

from ml_app.models import (
    InternalExplainRequest,
    InternalExplainResponse,
    InternalPredictRequest,
    InternalPredictResponse,
)
from ml_app.services.explanation import build_explanation
from ml_app.services.prediction import run_prediction

app = FastAPI(title="ml-service", version="0.1.0")


@app.get("/health")
def health() -> dict[str, bool]:
    return {"ok": True}


@app.post("/internal/predict", response_model=InternalPredictResponse)
def predict(request: InternalPredictRequest) -> InternalPredictResponse:
    return run_prediction(request)


@app.post("/internal/explain", response_model=InternalExplainResponse)
def explain(request: InternalExplainRequest) -> InternalExplainResponse:
    return build_explanation(request)
