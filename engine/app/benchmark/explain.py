"""Explicación de la auditoría del plan: hechos, redacción con Gemini (si hay clave), control y respaldo.

Mismo esquema que el explicador del embudo (`app/explain/`): el LLM solo recibe hechos ya calculados y formateados
por el motor; su texto pasa por `common_violations` (todo número y código tiene que estar en los hechos, sin enlaces ni
listas ni muletillas) y, si algo falla, se muestra la explicación por plantillas. Los hechos no llevan nada que la
persona escribió a mano (nombres, links): solo códigos, nombres del catálogo o del proveedor, fechas y montos.
"""
from __future__ import annotations

import re
from typing import Literal

from pydantic import BaseModel, ConfigDict

from app.benchmark.models import ItemReport, Report
from app.domain.money import fmt
from app.explain.gemini import ExplanationUnavailable, GeminiExplainer, body_for
from app.explain.integrity import common_violations
from app.services.alerts import report as alert
from app.services.cache import Cache, cache_key

CACHE_TTL_S = 30 * 24 * 3600

VERDICT_LABEL = {"keep": "mantener", "cheaper": "más barata", "better": "mejor alternativa",
                 "no_comparison": "sin comparación"}
REASON_LABEL = {
    "missing_fields": "faltan datos del ítem",
    "missing_price": "falta el precio",
    "fx_unavailable": "no pudimos convertir la moneda",
    "module_not_quoted": "no se cotizó ese servicio",
    "not_in_trip": "no es parte de este viaje",
    "no_offers": "la búsqueda no trajo opciones comparables",
    "below_threshold": "el ahorro es menor al mínimo que vale la pena",
    "plan_is_cheapest": "tu precio es el más bajo",
    "penalty_exceeds_saving": "la penalidad por cancelar se come el ahorro",
}


class ItemFact(BaseModel):
    model_config = ConfigDict(extra="forbid")
    item: str
    verdict: str
    reason: str | None = None
    your_price: str | None = None
    best_price: str | None = None
    saving: str | None = None
    net_saving: str | None = None
    booked: bool
    penalty_known: bool
    improvement: str | None = None
    alerts: list[str] = []


class AuditFacts(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: Literal[1] = 1
    travelers: int
    items_reviewed: int  # el texto puede decir cuántos ítems se revisaron: el número tiene que estar en los hechos
    items: list[ItemFact]
    plan_total: str | None = None
    potential_saving: str | None = None


class AuditExplanation(BaseModel):
    text: str
    source: Literal["ai", "rules"]


def _money(minor: int | None) -> str | None:
    return None if minor is None else fmt(minor)


def item_fact(r: ItemReport) -> ItemFact:
    return ItemFact(
        item=r.label, verdict=VERDICT_LABEL[r.verdict], reason=REASON_LABEL[r.reason] if r.reason else None,
        your_price=_money(r.baseline_minor), best_price=_money(r.cheapest.cost_minor if r.cheapest else None),
        saving=_money(r.saving_minor) if r.saving_minor and r.saving_minor > 0 else None,
        net_saving=_money(r.net_saving_minor) if r.status == "booked" else None,
        booked=r.status == "booked", penalty_known=r.penalty_usd_minor is not None,
        improvement=r.improvement if r.verdict == "better" else None, alerts=[a.text for a in r.alerts])


def build_facts(rep: Report, travelers: int) -> AuditFacts:
    t = rep.totals
    return AuditFacts(travelers=travelers, items_reviewed=len(rep.items), items=[item_fact(r) for r in rep.items],
                      plan_total=_money(t.plan_minor) if t.priced_items else None,
                      potential_saving=_money(t.potential_saving_minor) if t.potential_saving_minor else None)


SYSTEM_PROMPT = """\
Sos el redactor de TravelOpt, un optimizador de viajes. Tu única tarea es resumir en lenguaje natural un JSON con la \
auditoría del plan de viaje que la persona ya tiene, ítem por ítem, contra las opciones que encontró la búsqueda.

Reglas obligatorias:
1. Usá SOLO la información del JSON. No agregues hechos, causas, consejos ni contexto propio.
2. Cada número, monto o fecha que escribas tiene que aparecer tal cual en el JSON. No calcules, no sumes, no redondees \
y no conviertas monedas.
3. Empezá por "potential_saving" si existe. Después nombrá los ítems con "verdict" igual a "más barata" o "mejor \
alternativa", con su ahorro o su mejora. Decí en una frase cuáles conviene mantener.
4. Si un ítem tiene "booked": true y "penalty_known": false, aclará que el ahorro depende de la penalidad por cancelar. \
Nunca digas que se puede cancelar gratis.
5. Si un ítem tiene "alerts", mencioná la alerta con sus palabras.
6. No nombres proveedores, aerolíneas, hoteles ni sitios que no estén en el JSON. No sugieras otros destinos ni fechas.
7. Tono profesional y resolutivo, en español rioplatense (vos). Sin saludos, sin muletillas ("che", "la verdad"), sin \
disculpas ni frases de relleno. Entre 2 y 5 oraciones, máximo 110 palabras.
8. Texto plano: sin listas, sin títulos, sin negritas, sin enlaces, sin emojis.
"""

# Afirmaciones que el JSON nunca respalda: una cancelación gratuita o un reembolso.
_UNSUPPORTED = re.compile(r"cancel\w*\s+(?:gratis|sin\s+costo|sin\s+cargo)|reembols", re.IGNORECASE)


def audit_violations(text: str, facts: AuditFacts) -> list[str]:
    problems = common_violations(text, facts.model_dump_json())
    if _UNSUPPORTED.search(text):
        problems.append("afirma una cancelación gratuita o un reembolso")
    return problems


def _join(items: list[str]) -> str:
    return items[0] if len(items) == 1 else f"{', '.join(items[:-1])} y {items[-1]}"


def fallback_text(facts: AuditFacts) -> str:
    """Resumen determinístico, sin LLM, con la misma información."""
    n = facts.items_reviewed
    parts = [f"Revisamos {n} ítem{'s' if n > 1 else ''} de tu plan."]
    if facts.potential_saving:
        parts.append(f"Cambiando lo que conviene, podés ahorrar {facts.potential_saving}.")
    for f in facts.items:
        if f.verdict == "más barata":
            extra = " (depende de la penalidad por cancelar)" if f.booked and not f.penalty_known else ""
            parts.append(f"{f.item}: hay una opción de {f.best_price}, {f.saving} menos{extra}.")
        elif f.verdict == "mejor alternativa":
            parts.append(f"{f.item}: hay una opción con {f.improvement}, a {f.best_price}.")
    keep = [f.item for f in facts.items if f.verdict == "mantener"]
    if keep:
        parts.append(f"Conviene mantener: {_join(keep)}.")
    for f in facts.items:
        parts.extend(f"{f.item}: {a}" for a in f.alerts)
    pending = [f.item for f in facts.items if f.verdict == "sin comparación"]
    if pending:
        parts.append(f"Sin comparación: {_join(pending)}.")
    return " ".join(parts)


async def explain_audit(facts: AuditFacts, cache: Cache, explainer: GeminiExplainer | None) -> AuditExplanation:
    """Texto del LLM cacheado por contenido de los hechos (solo si pasó el control); si no, el de respaldo."""
    if explainer is None:
        return AuditExplanation(text=fallback_text(facts), source="rules")
    key = cache_key("gemini-audit", explainer.model, {"facts": facts.model_dump(mode="json")})
    hit = await cache.entry(key)
    if hit is not None and isinstance(hit.value, str):
        return AuditExplanation(text=hit.value, source="ai")
    try:
        text = await explainer.write(body_for(SYSTEM_PROMPT, f"Auditoría del plan (JSON):\n{facts.model_dump_json()}"))
    except ExplanationUnavailable as exc:
        alert("explanation_unavailable", "warning", provider="gemini", error=str(exc)[:80])
        return AuditExplanation(text=fallback_text(facts), source="rules")
    problems = audit_violations(text, facts)
    if problems:
        alert("explanation_rejected", "warning", provider="gemini", error="; ".join(problems)[:200])
        return AuditExplanation(text=fallback_text(facts), source="rules")
    await cache.set(key, "gemini", text, CACHE_TTL_S)
    return AuditExplanation(text=text, source="ai")
