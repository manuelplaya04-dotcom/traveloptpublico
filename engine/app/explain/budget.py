"""Por qué el viaje no entra en el presupuesto y qué ajuste lo destraba, con números exactos del optimizador.

El presupuesto es una referencia blanda (`app/optimizer/solver.py`): la búsqueda devuelve igual el viaje más barato
que cumple todo y marca `over_budget` con la diferencia exacta. Esta explicación:
1. Reparte el óptimo por módulo (vuelos, alojamiento, actividades, traslados), con los mismos centavos del total.
2. Vuelve a correr el optimizador sobre las MISMAS ofertas guardadas (ninguna API externa) aflojando un paso cada
   condición que descartó opciones (las mismas palancas que el embudo) y, si se cotizaron, sin actividades. De cada
   ajuste dice el total nuevo y si entra.
3. Redacta con Gemini si hay clave; el texto pasa por `common_violations` (todo número tiene que estar en los hechos).
   Si no, la plantilla.

Privacidad: los hechos no llevan el presupuesto ni su moneda, solo el total y cuánto se pasa (se puede deducir, pero
nada identifica a la persona). Decisión registrada en project_guidelines.md (decisión 28).
"""
from __future__ import annotations

import asyncio
from typing import Awaitable, Callable, Literal

from pydantic import BaseModel, ConfigDict

from app.domain.models import OfferSet, Services, TripRequest
from app.domain.money import fmt
from app.explain.facts import Module, quoted_modules, rejection_counts, relaxed_requests
from app.explain.gemini import ExplanationUnavailable, GeminiExplainer, body_for
from app.explain.integrity import common_violations, unquoted_mentions
from app.optimizer.service import degraded_kinds
from app.optimizer.solver import Itinerary, optimize
from app.services.alerts import report
from app.services.cache import Cache, cache_key, cached_entry

FACTS_VERSION = "budget-facts-v1"
CACHE_TTL_S = 30 * 24 * 3600
MAX_FITTING_IN_TEXT = 2  # la plantilla nombra los dos que más abaratan; los hechos tienen todos

CostModule = Literal["vuelos", "alojamiento", "actividades", "traslados"]


class ModuleCost(BaseModel):
    model_config = ConfigDict(extra="forbid")
    module: CostModule
    total: str


class BudgetAdjustment(BaseModel):
    """Un cambio y lo que calculó el optimizador con él (montos ya formateados: el LLM los copia, no los calcula)."""
    model_config = ConfigDict(extra="forbid")
    change: str
    best_total: str
    saving: str | None  # None: el cambio no abarata
    fits: bool
    still_over: str | None  # cuánto sigue faltando si no entra


class BudgetFacts(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: Literal[1] = 1
    quoted: list[Module]
    destinations: list[str]
    travelers: int
    best_total: str
    over_by: str
    by_module: list[ModuleCost]
    adjustments: list[BudgetAdjustment]


class BudgetExplanation(BaseModel):
    text: str
    source: Literal["ai", "rules"]
    facts: BudgetFacts


def module_costs(it: Itinerary) -> dict[CostModule, int]:
    """Reparto exacto del total por módulo: la suma da `it.total_minor` al centavo."""
    return {
        "vuelos": sum(f.cost_minor for f in it.flights),
        "alojamiento": sum(p.lodging.cost_minor for p in it.stays if p.lodging),
        "actividades": sum(p.activities.cost_minor for p in it.stays),
        "traslados": sum(p.transport_cost_minor for p in it.stays),
    }


def adjustment_requests(req: TripRequest, counts: dict[str, int], costs: dict[CostModule, int]
                        ) -> list[tuple[str, TripRequest]]:
    """Ajustes a probar, en orden fijo: las condiciones que descartaron opciones (como el embudo) y, si las actividades
    se cotizaron y cuestan algo, el viaje sin ellas (solo si queda otro módulo cotizado)."""
    # frases que completan "Con …, el total baja a …"
    out = [(f"{lever.setting} en {lever.show(proposed)} (en vez de {lever.show(current)})", relaxed)
           for lever, current, proposed, relaxed in relaxed_requests(req, counts)]
    s = req.services
    if s.activities and costs["actividades"] > 0 and (s.flights or s.lodging):
        out.append(("el viaje sin actividades",
                    req.model_copy(update={"services": Services(flights=s.flights, lodging=s.lodging, activities=False)})))
    return out


def adjustment(change: str, base_total: int, budget: int, total: int) -> BudgetAdjustment:
    return BudgetAdjustment(change=change, best_total=fmt(total), saving=fmt(base_total - total) if total < base_total else None,
                            fits=total <= budget, still_over=fmt(total - budget) if total > budget else None)


async def compute_facts(req: TripRequest, summary: dict, offers: OfferSet, slots: asyncio.Semaphore) -> BudgetFacts | None:
    """None si el pedido no tiene presupuesto o el óptimo entra (no hay nada que explicar)."""
    budget = req.budget_minor
    degraded = degraded_kinds(summary)
    async with slots:  # mismo tope de CP-SAT simultáneos que las búsquedas
        res = await asyncio.to_thread(optimize, req, offers, "cpsat", degraded)
    if budget is None or not res.itineraries or res.itineraries[0].total_minor <= budget:
        return None
    best = res.itineraries[0]
    costs = module_costs(best)
    totals: list[tuple[int, int, str]] = []  # (total, orden de la palanca, cambio)
    for i, (change, relaxed) in enumerate(adjustment_requests(req, rejection_counts(summary.get("diagnostics")), costs)):
        async with slots:
            alt = await asyncio.to_thread(optimize, relaxed, offers, "cpsat", degraded)
        if alt.itineraries:  # aflojar nunca deja sin viaje, pero si pasara no se afirma nada
            totals.append((alt.itineraries[0].total_minor, i, change))
    # el que más abarata primero; a igual total, el orden fijo de las palancas (determinismo)
    adjustments = [adjustment(change, best.total_minor, budget, t) for t, _, change in sorted(totals)]
    names = {c.code: c.name or c.code for c in req.cities}
    return BudgetFacts(
        quoted=quoted_modules(req), destinations=[names[c.code] for c in req.cities], travelers=req.pax,
        best_total=fmt(best.total_minor), over_by=fmt(best.total_minor - budget),
        by_module=[ModuleCost(module=m, total=fmt(v)) for m, v in costs.items() if v > 0],
        adjustments=adjustments,
    )


SYSTEM_PROMPT = """\
Explicás en español rioplatense (voseo) por qué un viaje no entra en el presupuesto de la persona y qué ajuste lo \
destraba. Recibís hechos en JSON calculados por el optimizador. Reglas:
- Usá solo números y montos que estén en los hechos, copiados tal cual. No calcules ni redondees nada.
- Empezá por el total y cuánto se pasa. Si algún ajuste tiene "fits": true, nombralo primero con su total.
- Si ningún ajuste entra, decilo y nombrá el que más baja el total con lo que sigue faltando.
- Si no hay ajustes, decí que para entrar hay que subir el presupuesto o cambiar destinos, fechas o noches.
- Nunca prometas precios futuros ni descuentos. Sin listas, sin enlaces, sin saludos ni disculpas. Hasta 4 oraciones.
"""


def budget_violations(text: str, facts: BudgetFacts) -> list[str]:
    return common_violations(text, facts.model_dump_json()) + unquoted_mentions(text, list(facts.quoted))


def _join(items: list[str]) -> str:
    return items[0] if len(items) == 1 else f"{', '.join(items[:-1])} y {items[-1]}"


def fallback_text(facts: BudgetFacts) -> str:
    parts = [f"El viaje más barato que cumple todas tus condiciones cuesta {facts.best_total} y se pasa de tu "
             f"presupuesto por {facts.over_by}."]
    if len(facts.by_module) > 1:
        parts.append("Se reparte así: " + _join([f"{m.module} {m.total}" for m in facts.by_module]) + ".")
    fitting = [a for a in facts.adjustments if a.fits]
    cheaper = [a for a in facts.adjustments if a.saving]  # ya vienen del que más abarata al que menos
    for a in fitting[:MAX_FITTING_IN_TEXT]:
        parts.append(f"Con {a.change}, el total baja a {a.best_total} y entra.")
    if not fitting and cheaper:
        parts.append(f"Con {cheaper[0].change}, el total baja a {cheaper[0].best_total}, pero sigue "
                     f"{cheaper[0].still_over} por encima.")
    if not cheaper:
        parts.append("Ninguna condición que puedas aflojar lo abarata: para que entre hay que subir el presupuesto o "
                     "cambiar destinos, fechas o noches.")
    return " ".join(parts)


async def explain_budget(run_id: str, req: TripRequest, summary: dict, load_offers: Callable[[], Awaitable[OfferSet]],
                         cache: Cache, slots: asyncio.Semaphore, explainer: GeminiExplainer | None
                         ) -> BudgetExplanation | None:
    async def facts_fetch() -> dict:
        facts = await compute_facts(req, summary, await load_offers(), slots)
        return {"facts": facts.model_dump(mode="json") if facts else None}

    entry, _ = await cached_entry(cache, cache_key(FACTS_VERSION, "run", {"run": run_id}), FACTS_VERSION, CACHE_TTL_S,
                                  facts_fetch)
    raw = entry.value.get("facts") if isinstance(entry.value, dict) else None
    if raw is None:
        return None
    facts = BudgetFacts.model_validate(raw)
    if explainer is None:
        return BudgetExplanation(text=fallback_text(facts), source="rules", facts=facts)
    key = cache_key("gemini-budget", explainer.model, {"facts": facts.model_dump(mode="json")})
    hit = await cache.entry(key)
    if hit is not None and isinstance(hit.value, str):
        return BudgetExplanation(text=hit.value, source="ai", facts=facts)
    try:
        text = await explainer.write(body_for(SYSTEM_PROMPT, f"Hechos del presupuesto (JSON):\n{facts.model_dump_json()}"))
    except ExplanationUnavailable as exc:
        report("explanation_unavailable", "warning", provider="gemini", error=str(exc)[:80])
        return BudgetExplanation(text=fallback_text(facts), source="rules", facts=facts)
    problems = budget_violations(text, facts)
    if problems:
        report("explanation_rejected", "warning", provider="gemini", error="; ".join(problems)[:200])
        return BudgetExplanation(text=fallback_text(facts), source="rules", facts=facts)
    await cache.set(key, "gemini", text, CACHE_TTL_S)
    return BudgetExplanation(text=text, source="ai", facts=facts)
