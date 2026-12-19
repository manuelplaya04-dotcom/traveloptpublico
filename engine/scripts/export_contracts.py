"""Exporta el contrato canónico a JSON Schema (lo consumen el frontend y los tests de contrato).

    uv run python -m scripts.export_contracts

`tests/test_contracts.py` falla si un modelo cambió y no se volvió a exportar.
"""
import json
from pathlib import Path

from pydantic import BaseModel

from app.benchmark.models import Plan
from app.domain.models import OfferSet, TripRequest

OUT = Path(__file__).resolve().parents[2] / "contracts"
MODELS: tuple[type[BaseModel], ...] = (TripRequest, OfferSet, Plan)


def schema_path(model: type[BaseModel]) -> Path:
    return OUT / f"{model.__name__}.schema.json"


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    for model in MODELS:
        path = schema_path(model)
        path.write_text(json.dumps(model.model_json_schema(), indent=2, ensure_ascii=False), encoding="utf-8")
        print("escrito", path)
