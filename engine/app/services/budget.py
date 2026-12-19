"""Presupuesto de la persona -> centavos de USD del total del viaje (lo que compara el optimizador).

Se resuelve una sola vez, al crear la corrida, y el resultado queda en el pedido guardado: misma corrida, mismo
presupuesto (determinismo), aunque la cotización cambie después.

- En dólares no consulta nada. Pesos al dólar tarjeta; euros y reales al cruce oficial (`app/services/fx.py`).
- "Por persona" multiplica por los viajeros en la moneda original y convierte una sola vez (un único redondeo).
- Sin cotización (fuente caída y sin respaldo guardado) es un error explícito: nunca se usa una tasa supuesta ni se
  busca "sin presupuesto" a escondidas.
"""
from __future__ import annotations

import httpx

from app.domain.models import TripRequest
from app.services.cache import Cache
from app.services.fx import ars_rates, cross_rates, to_usd_minor

MAX_BUDGET_MINOR = 10**10  # el mismo tope que `TripRequest.budget_minor`


class BudgetFxUnavailable(Exception):
    """No hay cotización para la moneda del presupuesto."""


class BudgetOutOfRange(Exception):
    """El presupuesto convertido supera el tope del contrato."""


async def resolve_budget(req: TripRequest, client: httpx.AsyncClient, cache: Cache) -> TripRequest:
    b = req.budget
    if b is None:
        return req  # sin dato de la persona: queda el `budget_minor` que vino (o ninguno)
    amount = b.amount_minor * (req.pax if b.scope == "per_person" else 1)
    ars = await ars_rates(client, cache) if b.currency == "ARS" else None
    cross = await cross_rates(client, cache) if b.currency in ("EUR", "BRL") else None
    usd = to_usd_minor(amount, b.currency, ars.tarjeta.cents_per_usd if ars else None,
                       cross.eur_usd_ppm if cross else None, cross.brl_usd_ppm if cross else None)
    if usd is None:
        raise BudgetFxUnavailable(b.currency)
    if usd > MAX_BUDGET_MINOR:
        raise BudgetOutOfRange(usd)
    return req.model_copy(update={"budget_minor": usd})
