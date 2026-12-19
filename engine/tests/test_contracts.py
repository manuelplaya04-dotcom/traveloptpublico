"""Los JSON Schema de `contracts/` son el contrato que lee la web: tienen que coincidir con los modelos del motor.

Entre el 2026-11-19 y el 2026-12-19 `TripRequest` y `OfferSet` cambiaron (franja horaria opcional, segmentos) sin
volver a exportarse, y nada lo detectó.
"""
import json

import pytest
from pydantic import BaseModel

from scripts.export_contracts import MODELS, schema_path


@pytest.mark.parametrize("model", MODELS, ids=lambda m: m.__name__)
def test_contrato_exportado_al_dia(model: type[BaseModel]) -> None:
    saved = json.loads(schema_path(model).read_text("utf-8"))
    assert saved == model.model_json_schema(), "Correr: uv run python -m scripts.export_contracts"
