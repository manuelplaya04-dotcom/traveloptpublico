"""Orquestación de una auditoría: cotización (solo si el plan la necesita), comparación y explicación."""
from __future__ import annotations

import asyncio

import httpx

from app.benchmark.compare import audit
from app.benchmark.explain import AuditExplanation, build_facts, explain_audit
from app.benchmark.models import FxUsed, Plan, Report
from app.domain.legal import LegalRules
from app.domain.models import OfferSet, TripRequest
from app.explain.gemini import GeminiExplainer
from app.services.cache import Cache
from app.services.fx import ars_rates, cross_rates


async def plan_fx(plan: Plan, client: httpx.AsyncClient, cache: Cache) -> FxUsed | None:
    """Cotizaciones que pide el plan, en paralelo. Un plan todo en dólares no hace ninguna llamada. Si una fuente
    falla, esa moneda queda sin cotización (`None`) y sus ítems salen "sin comparación": nunca se inventa una tasa."""
    currencies = {i.currency for i in plan.items}
    if currencies <= {"USD"}:
        return None

    async def nothing() -> None:
        return None

    ars, eur = await asyncio.gather(ars_rates(client, cache) if "ARS" in currencies else nothing(),
                                    cross_rates(client, cache) if "EUR" in currencies else nothing())
    return FxUsed(ars_cents_per_usd=ars.tarjeta.cents_per_usd if ars else None,
                  eur_usd_ppm=eur.eur_usd_ppm if eur else None,
                  stale=bool((ars and ars.stale) or (eur and eur.stale)))


async def run_benchmark(req: TripRequest, offers: OfferSet, plan: Plan, legal: LegalRules, fx: FxUsed | None,
                        slots: asyncio.Semaphore, cache: Cache,
                        explainer: GeminiExplainer | None) -> tuple[Report, AuditExplanation]:
    async with slots:  # comparte el tope de CP-SAT simultáneos con las búsquedas (combinaciones de unidades)
        rep = await asyncio.to_thread(audit, req, offers, plan, legal, fx)
    return rep, await explain_audit(build_facts(rep, req.pax), cache, explainer)
