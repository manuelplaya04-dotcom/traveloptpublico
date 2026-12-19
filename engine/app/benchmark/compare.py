"""Auditoría determinística de un plan existente contra las ofertas guardadas de la búsqueda.

Por cada ítem del plan (vuelo, alojamiento o actividad):
1. Se buscan las ofertas comparables de la búsqueda (mismo tramo y día, misma estadía, misma actividad) que cumplen
   las restricciones duras de la persona: los mismos filtros y las mismas reglas de costo que el optimizador
   (`flight_rejection`/`flight_cost`, `lodging_options`, `activity_rejection`). Ninguna consulta a proveedores.
2. Veredicto con reglas objetivas, sin opiniones:
   - **cheaper** ("Más barata"): la más barata ahorra al menos `max(USD 10, 2 %)` del precio del ítem. Si ya está
     comprado y la persona conoce la penalidad, cuenta el ahorro neto; si no la conoce, el ahorro es bruto y se avisa.
   - **better** ("Mejor alternativa"): una opción mejora un dato que la persona cargó (menos escalas, mejor puntuación,
     informa cocina si la pidió, cumple la norma local), con su diferencia de costo.
   - **keep** ("Mantener"): ninguna de las dos cosas.
   - **no_comparison**: falta un dato, el módulo no se cotizó, el ítem no es del viaje o la búsqueda no trajo ofertas
     comparables. El motivo viaja en `reason` y los campos que faltan en `missing`.
3. Alertas legales y logísticas sobre el propio plan (alquiler que la norma local no permite, cocina, fechas fuera del
   viaje, estadías superpuestas).

Todo es entero en centavos de USD (la moneda original se conserva solo para mostrar).
"""
from __future__ import annotations

import unicodedata
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, timedelta

from app.benchmark.models import (AlertOut, ActivityItem, FlightItem, FxUsed, ItemReport, LodgingItem, Option, Plan,
                                  PlanItem, Report, Totals)
from app.domain.legal import LegalRules
from app.domain.models import OfferSet, TripRequest
from app.domain.money import apply_bps, fmt
from app.optimizer.filters import activity_rejection, flight_cost, flight_rejection
from app.optimizer.lodging import lodging_options
from app.optimizer.skeletons import Leg, Stay
from app.services.fx import to_usd_minor

MIN_SAVING_MINOR = 1_000  # USD 10: por debajo, cambiar no compensa el trámite
MIN_SAVING_BPS = 200  # 2 % del precio del ítem
BETTER_RATING_DELTA = 0.5  # mejora de puntuación que se considera medible (escala 0 a 10)
HOME = "HOME"  # ciudad de origen del viaje (los aeropuertos de salida)
# Códigos IATA de área metropolitana de las ciudades de salida (los de destino son los códigos del catálogo).
METRO_AIRPORTS: dict[str, frozenset[str]] = {"BUE": frozenset({"EZE", "AEP"})}


def saving_threshold(baseline_minor: int) -> int:
    return max(MIN_SAVING_MINOR, apply_bps(baseline_minor, MIN_SAVING_BPS))


def _day(d: date) -> str:
    return d.strftime("%d/%m")


def _tokens(text: str) -> frozenset[str]:
    plain = unicodedata.normalize("NFKD", text.casefold())
    plain = "".join(ch if ch.isalnum() else " " for ch in plain if not unicodedata.combining(ch))
    return frozenset(plain.split())


def same_activity(wanted: str, offered: str) -> bool:
    """Coincidencia determinística por palabras: iguales, o todas las palabras de una (al menos 2) están en la otra.
    Con una sola palabra solo vale la igualdad exacta ("tour" no coincide con cualquier tour)."""
    a, b = _tokens(wanted), _tokens(offered)
    if not a or not b:
        return False
    if a == b:
        return True
    small, big = (a, b) if len(a) <= len(b) else (b, a)
    return len(small) >= 2 and small <= big


@dataclass(frozen=True)
class Context:
    req: TripRequest
    offers: OfferSet
    legal: LegalRules
    fx: FxUsed | None

    @property
    def city_of(self) -> dict[str, str]:
        """Aeropuerto o código de ciudad -> ciudad del viaje. Los links de Despegar o Kayak traen códigos de área
        metropolitana (BUE, NYC): valen si corresponden a una ciudad del viaje o a los aeropuertos de salida."""
        out = {c.code: c.code for c in self.req.cities}
        out.update({a: c.code for c in self.req.cities for a in c.airports})
        out.update({metro: HOME for metro, airports in METRO_AIRPORTS.items()
                    if set(self.req.origin_airports) & airports})
        out.update({a: HOME for a in self.req.origin_airports})
        return out

    def name(self, code: str) -> str:
        if code == HOME:
            return "tu ciudad de origen"
        return next((c.name or c.code for c in self.req.cities if c.code == code), code)

    @property
    def window(self) -> tuple[date, date]:
        """Días que puede abarcar el viaje: la noche anterior a la primera (vuelo nocturno) hasta la última vuelta."""
        r = self.req
        return r.first_checkin_from - timedelta(days=1), r.first_checkin_to + timedelta(days=r.total_nights_max)

    def usd(self, amount_minor: int | None, currency: str) -> int | None:
        if amount_minor is None:
            return None
        fx = self.fx or FxUsed()
        return to_usd_minor(amount_minor, currency, fx.ars_cents_per_usd, fx.eur_usd_ppm)

    def outside(self, *days: date) -> bool:
        lo, hi = self.window
        return any(d < lo or d > hi for d in days)


BetterPick = Callable[[list[Option]], tuple[Option, str] | None]


def _base(item: PlanItem, label: str, ctx: Context, **extra) -> ItemReport:
    return ItemReport(id=item.id, kind=item.kind, label=label, status=item.status, currency=item.currency,
                      original_minor=item.price_minor, baseline_minor=ctx.usd(item.price_minor, item.currency), **extra)


def _no_comparison(item: PlanItem, label: str, ctx: Context, reason, missing=(), alerts=()) -> ItemReport:
    return _base(item, label, ctx, verdict="no_comparison", reason=reason, missing=list(missing), alerts=list(alerts))


def decide(item: PlanItem, label: str, ctx: Context, options: list[Option], better_of: BetterPick,
           tradeoffs_of: Callable[[Option], list[str]], alerts: list[AlertOut]) -> ItemReport:
    """Veredicto con las reglas de arriba. `options` ya filtradas por restricciones duras, ordenadas por costo e id."""
    if not options:
        return _no_comparison(item, label, ctx, "no_offers", alerts=alerts)
    cheapest = options[0]
    picked = better_of(options)
    better, improvement = picked if picked else (None, None)
    report = _base(item, label, ctx, verdict="keep", cheapest=cheapest, better=better, improvement=improvement,
                   alerts=alerts)
    if item.price_minor is None:
        return report.model_copy(update={"verdict": "no_comparison", "reason": "missing_price", "missing": ["price_minor"]})
    baseline = report.baseline_minor
    if baseline is None:
        return report.model_copy(update={"verdict": "no_comparison", "reason": "fx_unavailable"})
    saving = baseline - cheapest.cost_minor
    booked = item.status == "booked"
    penalty = ctx.usd(item.penalty_minor, item.currency) if booked else None
    net = (saving - penalty if penalty is not None else None) if booked else saving
    notes = tradeoffs_of(cheapest)
    threshold = saving_threshold(baseline)
    if booked:
        notes.append("Ya lo compraste: el ahorro es bruto, revisá la penalidad por cancelar antes de cambiar."
                     if penalty is None else f"Con la penalidad por cancelar ({fmt(penalty)}), el ahorro neto es "
                                             f"{fmt(net or 0)}.")
    update: dict = {"saving_minor": saving, "penalty_usd_minor": penalty, "net_saving_minor": net}
    if saving >= threshold and (net is None or net >= threshold):
        update |= {"verdict": "cheaper", "tradeoffs": notes}
    else:
        reason = ("penalty_exceeds_saving" if saving >= threshold else
                  "plan_is_cheapest" if saving <= 0 else "below_threshold")
        update |= {"verdict": "better" if better else "keep", "reason": reason,
                   "tradeoffs": tradeoffs_of(better) if better else []}
    return report.model_copy(update=update)


# ---------------------------------------------------------------- vuelos


def audit_flight(item: FlightItem, ctx: Context) -> ItemReport:
    label = f"Vuelo {item.origin or '?'} a {item.destination or '?'}" + (f" del {_day(item.date)}" if item.date else "")
    if not ctx.req.services.flights:
        return _no_comparison(item, label, ctx, "module_not_quoted")
    missing = [f for f in ("origin", "destination", "date") if getattr(item, f) is None]
    if missing:
        return _no_comparison(item, label, ctx, "missing_fields", missing)
    assert item.origin and item.destination and item.date  # para mypy: missing vacío
    city_of = ctx.city_of
    a, b = city_of.get(item.origin), city_of.get(item.destination)
    if a is None or b is None or a == b:
        alert = AlertOut(code="not_in_trip", text=f"El tramo {item.origin} a {item.destination} no es parte de este "
                                                  "viaje: revisá los aeropuertos.")
        return _no_comparison(item, label, ctx, "not_in_trip", alerts=[alert])
    label = f"Vuelo {ctx.name(a)} a {ctx.name(b)} del {_day(item.date)}"
    alerts = [AlertOut(code="outside_trip", text=f"El vuelo del {_day(item.date)} queda fuera de las fechas del viaje.")
              ] if ctx.outside(item.date) else []
    c, pax = ctx.req.constraints, ctx.req.pax
    options = sorted(
        (Option(offer_id=f.id, provider=f.provider, label=f"{f.carrier} {f.origin} a {f.destination}",
                cost_minor=flight_cost(f, c, pax), deeplink=f.deeplink, date=f.depart_at.date(), stops=f.stops)
         for f in ctx.offers.flights
         if city_of.get(f.origin) == a and city_of.get(f.destination) == b and f.depart_at.date() == item.date
         and flight_rejection(f, Leg((f.origin,), (f.destination,), (item.date,),
                                     f.arrive_at.date() if b != HOME else None), c, pax) is None),
        key=lambda o: (o.cost_minor, o.offer_id))

    def better_of(opts: list[Option]) -> tuple[Option, str] | None:
        if item.stops is None:
            return None  # sin el dato de la persona no hay mejora medible
        fewer = [o for o in opts if o.stops is not None and o.stops < item.stops]
        if not fewer:
            return None
        less = item.stops - (fewer[0].stops or 0)
        return fewer[0], f"{less} escala{'s' if less > 1 else ''} menos"

    def tradeoffs_of(o: Option) -> list[str]:
        out = []
        if item.stops is not None and o.stops is not None and o.stops > item.stops:
            more = o.stops - item.stops
            out.append(f"{more} escala{'s' if more > 1 else ''} más que tu vuelo.")
        if c.checked_bags_per_pax:
            out.append(f"El precio incluye {c.checked_bags_per_pax} valija despachada por persona, como pediste.")
        return out

    return decide(item, label, ctx, options, better_of, tradeoffs_of, alerts)


# ---------------------------------------------------------------- alojamiento


def _legal_alert(item: LodgingItem, ctx: Context, nights: int) -> AlertOut | None:
    if item.lodging_type != "rental" or not item.city or ctx.legal.rental_allowed(item.city, nights):
        return None
    name = ctx.name(item.city)
    if item.city in ctx.legal.registration_required or not ctx.legal.complete:
        why = "exige un registro de la ciudad que no podemos verificar"
    else:
        why = f"pide al menos {ctx.legal.short_term_min_nights[item.city]} noches"
    return AlertOut(code="rental_not_legal",
                    text=f"En {name} un alquiler temporario de {nights} noches no cumple la norma local: {why}.")


def audit_lodging(item: LodgingItem, ctx: Context) -> ItemReport:
    city = item.city
    label = f"Alojamiento en {ctx.name(city)}" if city else "Alojamiento"
    if not ctx.req.services.lodging:
        return _no_comparison(item, label, ctx, "module_not_quoted")
    missing = [f for f in ("city", "check_in", "check_out") if getattr(item, f) is None]
    if not missing and item.check_out <= item.check_in:  # type: ignore[operator]
        missing = ["check_out"]
    if missing:
        return _no_comparison(item, label, ctx, "missing_fields", missing)
    assert city and item.check_in and item.check_out
    if city not in {c.code for c in ctx.req.cities}:
        alert = AlertOut(code="not_in_trip", text="Esa ciudad no es parte de este viaje.")
        return _no_comparison(item, label, ctx, "not_in_trip", alerts=[alert])
    stay = Stay(city, item.check_in, item.check_out)
    c, pax = ctx.req.constraints, ctx.req.pax
    alerts = [a for a in (_legal_alert(item, ctx, stay.nights),) if a]
    if c.require_kitchen and item.kitchen is not True:
        alerts.append(AlertOut(code="no_kitchen", text="Pediste cocina y tu alojamiento no la tiene.") if item.kitchen
                      is False else AlertOut(code="kitchen_unknown",
                                             text="Pediste cocina y no sabemos si tu alojamiento la tiene: confirmalo."))
    if ctx.outside(stay.check_in, stay.check_out):
        alerts.append(AlertOut(code="outside_trip", text="Las fechas del alojamiento quedan fuera de las del viaje."))
    label = f"Alojamiento en {ctx.name(city)} del {_day(stay.check_in)} al {_day(stay.check_out)}"
    options = [Option(offer_id=o["offer_id"], provider=o["provider"], label=o["name"], cost_minor=o["cost_minor"],
                      deeplink=o["deeplink"], rating=o["rating"], kitchen=o["kitchen"])
               for o in lodging_options(stay, ctx.offers.lodging, c, pax) if o["rejection"] is None]

    def better_of(opts: list[Option]) -> tuple[Option, str] | None:
        # todas las opciones ya cumplen la norma y la cocina pedida: la mejora es medible frente a tu plan
        if any(a.code == "rental_not_legal" for a in alerts):
            return opts[0], "cumple la norma local de alquileres"
        if c.require_kitchen and item.kitchen is not True:
            return opts[0], "informa cocina, como pediste"
        if item.rating is None:
            return None
        rated = [o for o in opts if o.rating is not None and o.rating >= item.rating + BETTER_RATING_DELTA]
        return (rated[0], f"puntuación {rated[0].rating:g} (la tuya, {item.rating:g})") if rated else None

    def tradeoffs_of(o: Option) -> list[str]:
        out = []
        if item.rating is not None and o.rating is not None and o.rating < item.rating:
            out.append(f"Puntuación {o.rating:g}, menor que la de tu alojamiento ({item.rating:g}).")
        if item.kitchen is True and o.kitchen is not True:
            out.append("No informa cocina." if o.kitchen is None else "No tiene cocina.")
        return out

    return decide(item, label, ctx, options, better_of, tradeoffs_of, alerts)


# ---------------------------------------------------------------- actividades


def audit_activity(item: ActivityItem, ctx: Context) -> ItemReport:
    city = item.city
    label = f"Actividad en {ctx.name(city)}" if city else "Actividad"
    if not ctx.req.services.activities:
        return _no_comparison(item, label, ctx, "module_not_quoted")
    missing = [f for f in ("city", "name") if getattr(item, f) is None]
    if missing:
        return _no_comparison(item, label, ctx, "missing_fields", missing)
    assert city and item.name
    if city not in {c.code for c in ctx.req.cities}:
        alert = AlertOut(code="not_in_trip", text="Esa ciudad no es parte de este viaje.")
        return _no_comparison(item, label, ctx, "not_in_trip", alerts=[alert])
    alerts = [AlertOut(code="outside_trip", text="La fecha de la actividad queda fuera de las del viaje.")
              ] if item.date and ctx.outside(item.date) else []
    weather = {(w.city, w.date): w for w in ctx.offers.weather}
    c, pax = ctx.req.constraints, ctx.req.pax
    matches = [a for a in ctx.offers.activities if a.city == city and same_activity(item.name, a.name)]
    # una entrada "en taquilla" se cuenta 0 porque no tiene precio publicado: no es una opción más barata
    options = sorted(
        (Option(offer_id=a.id, provider=a.provider, label=a.name, cost_minor=a.price_per_pax_minor * pax,
                deeplink=a.deeplink, date=a.date)
         for a in matches if a.price_source != "box_office"
         and activity_rejection(a, weather.get((a.city, a.date)), c) is None),
        key=lambda o: (o.cost_minor, o.date or date.min, o.offer_id))
    if matches:
        label = f"{matches[0].name} en {ctx.name(city)}"  # nombre del proveedor: el texto libre de la persona no viaja

    def tradeoffs_of(o: Option) -> list[str]:
        return [f"Es otro día: el {_day(o.date)}."] if item.date and o.date and o.date != item.date else []

    return decide(item, label, ctx, options, lambda _: None, tradeoffs_of, alerts)


# ---------------------------------------------------------------- plan completo


def _overlaps(reports: list[ItemReport], plan: Plan) -> None:
    """Dos alojamientos del plan en la misma ciudad con noches superpuestas: probablemente pagás dos veces."""
    stays = [(i, it) for i, it in enumerate(plan.items) if isinstance(it, LodgingItem) and it.city and it.check_in
             and it.check_out and it.check_in < it.check_out]
    for n, (i, a) in enumerate(stays):
        for j, b in stays[n + 1:]:
            if a.city == b.city and a.check_in < b.check_out and b.check_in < a.check_out:  # type: ignore[operator]
                alert = AlertOut(code="duplicated_stay", text="Tenés dos alojamientos con noches superpuestas en la "
                                                              "misma ciudad.")
                for k in (i, j):
                    if all(x.code != "duplicated_stay" for x in reports[k].alerts):
                        reports[k] = reports[k].model_copy(update={"alerts": [*reports[k].alerts, alert]})


AUDITORS: dict[str, Callable] = {"flight": audit_flight, "lodging": audit_lodging, "activity": audit_activity}


def audit(req: TripRequest, offers: OfferSet, plan: Plan, legal: LegalRules, fx: FxUsed | None = None) -> Report:
    ctx = Context(req, offers, legal, fx)
    reports = [AUDITORS[item.kind](item, ctx) for item in plan.items]
    _overlaps(reports, plan)
    priced = [r.baseline_minor for r in reports if r.baseline_minor is not None]
    totals = Totals(plan_minor=sum(priced), priced_items=len(priced), unpriced_items=len(reports) - len(priced),
                    potential_saving_minor=sum(r.net_saving_minor or 0 for r in reports if r.verdict == "cheaper"))
    return Report(items=reports, totals=totals, fx=fx)
