"""Cotización del dólar en Argentina, solo para mostrar precios en pesos.

El motor, CP-SAT y la base siguen en USD (centavos, `int`): esto no entra a ningún cálculo ni total que concilie. La web
convierte en el navegador lo que ya tiene en dólares.

- **Fuente:** dolarapi.com (pública, sin clave). Dos cotizaciones, las dos formas reales de pagar un viaje en dólares
  desde Argentina: tarjeta (oficial + percepciones) y MEP ("bolsa").
- **Caché en la base** (`api_cache`, la misma de clima y precios): 30 min. Vercel no comparte memoria entre instancias,
  así que sin esto cada instancia fría consultaría la API. El motor es el único que escribe en la base.
- **Degradación elegante (norma 4):** si la API falla o responde otra cosa, se sirve la última cotización guardada de
  hasta 24 h, marcada `stale`; si no hay, `None` y la web muestra USD con un aviso. Nunca se inventa una cotización.
- **Sin flotantes:** la cotización viaja como centavos de peso por dólar (`int`), así la web convierte con enteros.
- **Euro (modo "Mejorar mi plan actual"):** el plan de la persona puede venir en euros. El cruce sale de la misma fuente
  (euro oficial / dólar oficial, `/v1/cotizaciones`) en partes por millón (`int`), con la misma caché y degradación.
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Callable, Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, ValidationError

from app.services.cache import Cache, cache_key, cached_entry
from app.services.http import UpstreamError, fetch_json

PROVIDER = "dolarapi"
URL = "https://dolarapi.com/v1/dolares"
TTL_S = 30 * 60
STALE_MAX = timedelta(hours=24)
KEY = cache_key(PROVIDER, URL, {})
QUOTES_URL = "https://dolarapi.com/v1/cotizaciones"
QUOTES_KEY = cache_key(PROVIDER, QUOTES_URL, {})
PPM = 1_000_000


class _Row(BaseModel):
    model_config = ConfigDict(extra="ignore")
    casa: str
    venta: Decimal = Field(gt=0, lt=10**7, allow_inf_nan=False)
    fechaActualizacion: datetime


_ROWS: TypeAdapter[list[_Row]] = TypeAdapter(list[_Row])


class Rate(BaseModel):
    cents_per_usd: int = Field(gt=0)  # centavos de peso por dólar (1.475,50 ARS/USD -> 147550)
    updated_at: datetime  # cuándo la publicó la fuente


class ArsRates(BaseModel):
    tarjeta: Rate
    mep: Rate
    source: Literal["dolarapi.com"] = "dolarapi.com"
    fetched_at: datetime  # cuándo la trajo el motor
    stale: bool  # la fuente falló y es la última guardada (de hasta 24 h)


class FxPayloadError(UpstreamError):
    """La fuente respondió, pero sin las dos cotizaciones con el formato esperado."""


def _cents(venta: Decimal) -> int:
    return int((venta * 100).quantize(Decimal(1), rounding=ROUND_HALF_UP))


def pick(payload: object) -> dict:
    """Respuesta de dolarapi -> {tarjeta, mep} en centavos. Sin alguna de las dos, error (no se inventa la otra)."""
    try:
        rows = {r.casa: r for r in _ROWS.validate_python(payload)}
    except ValidationError as exc:
        raise FxPayloadError(PROVIDER, None, "formato inesperado") from exc
    t, m = rows.get("tarjeta"), rows.get("bolsa")  # "bolsa" es el MEP
    if t is None or m is None:
        raise FxPayloadError(PROVIDER, None, "faltan tarjeta o MEP")
    return {k: {"cents_per_usd": _cents(r.venta), "updated_at": r.fechaActualizacion.isoformat()}
            for k, r in (("tarjeta", t), ("mep", m))}


async def _fresh_or_stale(client: httpx.AsyncClient, cache: Cache, key: str, url: str, picker: Callable[[object], dict],
                          now: datetime | None) -> tuple[dict, datetime, bool] | None:
    """Valor de la caché (30 min) o de la fuente; si la fuente falla, el último guardado de hasta 24 h (stale)."""
    async def fetch() -> dict:
        return picker(await fetch_json(client, "GET", url, provider=PROVIDER, max_attempts=2))

    try:
        entry, _ = await cached_entry(cache, key, PROVIDER, TTL_S, fetch)
        return entry.value, entry.fetched_at, False
    except (UpstreamError, httpx.HTTPError):  # incluye el circuito abierto y el formato inesperado
        old = await cache.entry(key, stale_ok=True)
        if old is None or (now or datetime.now(UTC)) - old.fetched_at > STALE_MAX:
            return None
        return old.value, old.fetched_at, True


async def ars_rates(client: httpx.AsyncClient, cache: Cache, now: datetime | None = None) -> ArsRates | None:
    got = await _fresh_or_stale(client, cache, KEY, URL, pick, now)
    if got is None:
        return None
    value, fetched_at, stale = got
    return ArsRates.model_validate({**value, "fetched_at": fetched_at, "stale": stale})


class _Quote(BaseModel):
    model_config = ConfigDict(extra="ignore")
    moneda: str
    casa: str
    venta: Decimal = Field(gt=0, lt=10**7, allow_inf_nan=False)


_QUOTES: TypeAdapter[list[_Quote]] = TypeAdapter(list[_Quote])


class EurRate(BaseModel):
    eur_usd_ppm: int = Field(gt=0)  # dólares por euro, en partes por millón (1,0535 -> 1053500)
    fetched_at: datetime
    stale: bool


def pick_eur(payload: object) -> dict:
    """Cruce euro/dólar con las cotizaciones oficiales de la misma fuente. Sin alguna de las dos, error."""
    try:
        quotes = {(q.moneda, q.casa): q for q in _QUOTES.validate_python(payload)}
    except ValidationError as exc:
        raise FxPayloadError(PROVIDER, None, "formato inesperado") from exc
    eur, usd = quotes.get(("EUR", "oficial")), quotes.get(("USD", "oficial"))
    if eur is None or usd is None:
        raise FxPayloadError(PROVIDER, None, "faltan euro o dólar oficial")
    return {"eur_usd_ppm": int((eur.venta / usd.venta * PPM).quantize(Decimal(1), rounding=ROUND_HALF_UP))}


async def eur_usd(client: httpx.AsyncClient, cache: Cache, now: datetime | None = None) -> EurRate | None:
    got = await _fresh_or_stale(client, cache, QUOTES_KEY, QUOTES_URL, pick_eur, now)
    if got is None:
        return None
    value, fetched_at, stale = got
    return EurRate.model_validate({**value, "fetched_at": fetched_at, "stale": stale})


def half_up_div(num: int, den: int) -> int:
    """División entera con redondeo half-up (montos no negativos): la misma regla que `money.py`."""
    return (2 * num + den) // (2 * den)


def to_usd_minor(amount_minor: int, currency: str, ars_cents_per_usd: int | None, eur_usd_ppm: int | None) -> int | None:
    """Monto en centavos de su moneda -> centavos de USD, con enteros. None si falta la cotización: nunca se inventa."""
    if currency == "USD":
        return amount_minor
    if currency == "ARS":
        return None if ars_cents_per_usd is None else half_up_div(amount_minor * 100, ars_cents_per_usd)
    if currency == "EUR":
        return None if eur_usd_ppm is None else half_up_div(amount_minor * eur_usd_ppm, PPM)
    return None
