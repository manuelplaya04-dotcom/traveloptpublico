"""Contrato del modo "Mejorar mi plan actual": los ítems del plan de la persona (entrada) y el reporte (salida).

Separado del modelo canónico (`app/domain/models.py`): el plan de la persona no entra a `TripRequest`, así que no forma
parte de la clave de caché de ningún proveedor. Cambiar un precio o el estado de un ítem y volver a auditar compara contra
las mismas ofertas guardadas de la búsqueda, sin una sola consulta paga.

Faltantes explícitos: todo dato que la persona no cargó (o que el link no traía) llega como `None` y el reporte lo dice;
el motor nunca lo completa por inferencia.
"""
from __future__ import annotations

import ipaddress
from datetime import date as Day  # alias: varios modelos tienen un campo llamado `date`
from typing import Annotated, Literal
from urllib.parse import urlparse

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints

from app.domain.models import IATA

Currency = Literal["USD", "ARS", "EUR"]
Status = Literal["watching", "booked"]  # "Solo mirando" · "Ya comprado/reservado"
Verdict = Literal["keep", "cheaper", "better", "no_comparison"]

MAX_ITEMS = 20
MAX_LINK = 2048
MAX_MINOR = 10**10  # mismo tope que el presupuesto del pedido
# Hosts que nunca son una página pública de un proveedor (red local, nombres reservados para pruebas o documentación).
_RESERVED_SUFFIXES = (".localhost", ".local", ".internal", ".lan", ".home", ".test", ".example", ".invalid", ".onion")


def _public_https(v: str | None) -> str | None:
    """Mismo criterio que `safeHref` de la web: el link solo se muestra (el motor nunca lo pide). https, con un host
    público con nombre: sin credenciales, sin IP literal, sin localhost ni dominios reservados."""
    if v is None:
        return v
    if len(v) > MAX_LINK or any(ord(ch) < 0x21 for ch in v):
        raise ValueError("link demasiado largo o con caracteres de control")
    u = urlparse(v)
    host = (u.hostname or "").rstrip(".").lower()
    if u.scheme != "https" or not host or "@" in u.netloc or "." not in host:
        raise ValueError("link: solo https con un host público y sin credenciales")
    try:
        ipaddress.ip_address(host.strip("[]"))
    except ValueError:
        pass
    else:
        raise ValueError("link: no se aceptan direcciones IP")
    if host == "localhost" or host.endswith(_RESERVED_SUFFIXES):
        raise ValueError("link: host reservado")
    return v


PublicLink = Annotated[str | None, AfterValidator(_public_https)]
# Texto libre de la persona (nombre del hotel, aerolínea, actividad): una línea, sin marcado. Nunca viaja al LLM.
FreeText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120,
                                            pattern=r"^[^\x00-\x1f<>]+$")]
CityCode = Annotated[str, StringConstraints(pattern=r"^[A-Z]{2,5}$")]
ItemId = Annotated[str, StringConstraints(pattern=r"^[a-z0-9-]{1,40}$")]
Minor = Annotated[int, Field(ge=0, le=MAX_MINOR)]


class _Item(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: ItemId
    # Total del ítem para todo el grupo, en centavos de `currency`. None = no lo sabe todavía (se compara igual: el
    # reporte muestra la mejor opción encontrada, sin veredicto de ahorro).
    price_minor: Minor | None = None
    currency: Currency = "USD"
    status: Status = "watching"
    # Penalidad por cancelar, en la misma moneda. Solo cuenta si está comprado; None = no la conoce.
    penalty_minor: Minor | None = None
    link: PublicLink = None


class FlightItem(_Item):
    kind: Literal["flight"] = "flight"
    origin: IATA | None = None
    destination: IATA | None = None
    date: Day | None = None  # fecha local de salida
    stops: int | None = Field(None, ge=0, le=3)
    airline: FreeText | None = None


class LodgingItem(_Item):
    kind: Literal["lodging"] = "lodging"
    city: CityCode | None = None
    name: FreeText | None = None
    check_in: Day | None = None
    check_out: Day | None = None
    lodging_type: Literal["hotel", "rental"] | None = None
    rating: float | None = Field(None, ge=0, le=10)
    kitchen: bool | None = None  # None = no se sabe (igual que en las ofertas: no se supone que la tenga)


class ActivityItem(_Item):
    kind: Literal["activity"] = "activity"
    city: CityCode | None = None
    name: FreeText | None = None
    date: Day | None = None


PlanItem = Annotated[FlightItem | LodgingItem | ActivityItem, Field(discriminator="kind")]


class Plan(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items: list[PlanItem] = Field(min_length=1, max_length=MAX_ITEMS)


# ---------------------------------------------------------------- salida


class Option(BaseModel):
    """Una oferta de la búsqueda que se compara con el ítem. `cost_minor` en centavos de USD, con las mismas reglas de
    costo que el optimizador (valijas, impuestos por línea, combinación de unidades)."""
    offer_id: str
    provider: str
    label: str
    cost_minor: int
    deeplink: str | None = None
    date: Day | None = None
    stops: int | None = None
    rating: float | None = None
    kitchen: bool | None = None


class AlertOut(BaseModel):
    code: Literal["rental_not_legal", "no_kitchen", "kitchen_unknown", "outside_trip", "not_in_trip",
                  "duplicated_stay"]
    text: str


class ItemReport(BaseModel):
    id: str
    kind: Literal["flight", "lodging", "activity"]
    label: str
    verdict: Verdict
    # Por qué no hay comparación (solo con verdict "no_comparison") o por qué no hay ahorro que valga la pena.
    reason: Literal["missing_fields", "missing_price", "fx_unavailable", "module_not_quoted", "not_in_trip",
                    "no_offers", "below_threshold", "plan_is_cheapest", "penalty_exceeds_saving"] | None = None
    missing: list[str] = []  # campos que faltan para comparar (nombres del contrato)
    status: Status
    baseline_minor: int | None = None  # precio del ítem convertido a centavos de USD (None = sin precio o sin cotización)
    original_minor: int | None = None  # tal como lo cargó la persona (solo para mostrar)
    currency: Currency
    cheapest: Option | None = None  # la opción más barata que cumple tus condiciones
    better: Option | None = None  # mejora medible sobre un dato que la persona cargó
    improvement: str | None = None
    saving_minor: int | None = None  # baseline - cheapest (positivo = ahorrás)
    penalty_usd_minor: int | None = None
    net_saving_minor: int | None = None  # ahorro menos la penalidad, si está comprado y la conoce
    tradeoffs: list[str] = []
    alerts: list[AlertOut] = []


class Totals(BaseModel):
    plan_minor: int  # suma de los ítems con precio, en centavos de USD
    priced_items: int
    unpriced_items: int
    potential_saving_minor: int  # suma de los ahorros que valen la pena (netos si hay penalidad conocida)


class FxUsed(BaseModel):
    ars_cents_per_usd: int | None = None  # dólar tarjeta (centavos de peso por dólar)
    eur_usd_ppm: int | None = None  # euros a dólares, en partes por millón (1,0535 -> 1053500)
    stale: bool = False
    source: Literal["dolarapi.com"] = "dolarapi.com"


class Report(BaseModel):
    items: list[ItemReport]
    totals: Totals
    fx: FxUsed | None = None
