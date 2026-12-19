"""Modo "Mejorar mi plan actual": auditoría determinística de un plan existente contra las ofertas de la búsqueda."""
import asyncio
import json
import re
import uuid
from datetime import date, timedelta
from pathlib import Path

import httpx
import pytest
from pydantic import ValidationError

from app.benchmark.compare import MIN_SAVING_MINOR, audit, same_activity, saving_threshold
from app.benchmark.explain import audit_violations, build_facts, explain_audit, fallback_text
from app.benchmark.models import FxUsed, Plan
from app.benchmark.service import plan_fx
from app.domain.legal import FAIL_CLOSED, SEED_RULES
from app.domain.models import CityPlan, TripRequest
from app.optimizer.skeletons import build_query_plan, generate_skeletons
from app.providers.base import collect_offers
from app.providers.synthetic import SyntheticProvider
from app.services.cache import MemoryCache
from app.services.fx import half_up_div, pick_cross, to_usd_minor

TRIP = json.loads((Path(__file__).parents[1] / "fixtures/orlando_nyc_5pax/trip_request.json").read_text("utf-8"))

# Caso golden: F02 (EZE→MCO 08/07, 1 escala, sin valija incluida) es el vuelo más barato de ese día con las
# restricciones del caso: 5 × (890 + 40 de valija) = USD 4,650.00. El alojamiento elegido en Orlando cuesta 1,867.50.
FLIGHT = {"kind": "flight", "id": "f1", "origin": "EZE", "destination": "MCO", "date": "2027-07-08"}
ORL = {"kind": "lodging", "id": "l1", "city": "ORL", "check_in": "2027-07-08", "check_out": "2027-07-16"}
NYC_RENTAL = {"kind": "lodging", "id": "l2", "city": "NYC", "check_in": "2027-07-16", "check_out": "2027-07-20",
              "lodging_type": "rental"}
MK = {"kind": "activity", "id": "a1", "city": "ORL", "name": "Magic Kingdom", "date": "2027-07-15"}


def run(req, offers, *items, legal=SEED_RULES, fx=None):
    return audit(req, offers, Plan.model_validate({"items": list(items)}), legal, fx)


def one(req, offers, item, **kw):
    return run(req, offers, item, **kw).items[0]


# ---------------------------------------------------------------- veredictos


def test_vuelo_mas_caro_que_la_busqueda_da_mas_barata_con_el_ahorro_exacto(req, offers):
    r = one(req, offers, {**FLIGHT, "price_minor": 500_000})
    assert r.verdict == "cheaper" and r.cheapest.offer_id == "F02"
    assert r.cheapest.cost_minor == 465_000 and r.saving_minor == 35_000 == r.net_saving_minor
    assert "1 valija despachada" in r.tradeoffs[0]  # la opción incluye lo que pediste: la comparación es justa


def test_mismo_precio_o_ahorro_minimo_se_mantiene(req, offers):
    same = one(req, offers, {**FLIGHT, "price_minor": 465_000})
    assert (same.verdict, same.reason, same.saving_minor) == ("keep", "plan_is_cheapest", 0)
    tiny = one(req, offers, {**FLIGHT, "price_minor": 465_000 + MIN_SAVING_MINOR - 1})
    assert (tiny.verdict, tiny.reason) == ("keep", "below_threshold")
    assert saving_threshold(1_000_000) == 20_000 and saving_threshold(10_000) == MIN_SAVING_MINOR


def test_comprado_con_penalidad_conocida_cuenta_el_ahorro_neto(req, offers):
    eats = one(req, offers, {**FLIGHT, "price_minor": 500_000, "status": "booked", "penalty_minor": 30_000})
    assert (eats.verdict, eats.reason, eats.net_saving_minor) == ("keep", "penalty_exceeds_saving", 5_000)
    worth = one(req, offers, {**FLIGHT, "price_minor": 500_000, "status": "booked", "penalty_minor": 10_000})
    assert (worth.verdict, worth.net_saving_minor) == ("cheaper", 25_000)
    assert any("ahorro neto es USD 250.00" in t for t in worth.tradeoffs)


def test_comprado_sin_penalidad_conocida_avisa_y_no_suma_al_ahorro_posible(req, offers):
    rep = run(req, offers, {**FLIGHT, "price_minor": 500_000, "status": "booked"})
    r = rep.items[0]
    assert r.verdict == "cheaper" and r.net_saving_minor is None and r.penalty_usd_minor is None
    assert any("ahorro es bruto" in t for t in r.tradeoffs)
    assert rep.totals.potential_saving_minor == 0  # no es un ahorro seguro


def test_menos_escalas_es_una_mejora_medible_solo_si_la_persona_cargo_las_suyas(req, offers):
    # MCO→NYC del 16/07: todos directos. Con 1 escala declarada, el directo es mejor aunque cueste más.
    leg = {"kind": "flight", "id": "f2", "origin": "MCO", "destination": "LGA", "date": "2027-07-16"}
    r = one(req, offers, {**leg, "price_minor": 50_000, "stops": 1})
    assert (r.verdict, r.reason, r.improvement) == ("better", "plan_is_cheapest", "1 escala menos")
    assert r.better.stops == 0
    unknown = one(req, offers, {**leg, "price_minor": 50_000})
    assert unknown.verdict == "keep" and unknown.better is None  # sin el dato no se inventa una mejora


def test_alojamiento_mas_caro_da_la_opcion_que_eligio_el_optimizador(req, offers):
    r = one(req, offers, {**ORL, "price_minor": 250_000})
    assert r.verdict == "cheaper" and r.cheapest.offer_id == "H2@2027-07-08/2027-07-16"
    assert (r.cheapest.cost_minor, r.saving_minor) == (186_750, 63_250)


def test_alquiler_ilegal_en_nueva_york_alerta_y_propone_lo_que_cumple(req, offers):
    r = one(req, offers, {**NYC_RENTAL, "price_minor": 150_000})
    assert [a.code for a in r.alerts] == ["rental_not_legal"]
    assert "4 noches" in r.alerts[0].text and "30 noches" in r.alerts[0].text
    assert (r.verdict, r.improvement) == ("better", "cumple la norma local de alquileres")
    assert r.better.cost_minor - r.baseline_minor == 18_912  # diferencia de costo exacta


def test_normas_ilegibles_fallan_cerradas_tambien_en_la_auditoria(req, offers):
    r = one(req, offers, {**NYC_RENTAL, "check_out": "2027-08-20"}, legal=FAIL_CLOSED)
    assert r.alerts[0].code == "rental_not_legal" and "registro" in r.alerts[0].text


def test_cocina_pedida_y_no_informada_se_avisa(req, offers):
    kitchen = req.model_copy(update={"constraints": req.constraints.model_copy(update={"require_kitchen": True})})
    unknown = one(kitchen, offers, {**ORL, "price_minor": 250_000})
    assert "kitchen_unknown" in [a.code for a in unknown.alerts]
    no = one(kitchen, offers, {**ORL, "price_minor": 250_000, "kitchen": False})
    assert "no_kitchen" in [a.code for a in no.alerts]


def test_actividad_por_nombre_y_mas_barata_otro_dia(req, offers):
    r = one(req, offers, {**MK, "price_minor": 120_000})
    assert r.verdict == "cheaper" and r.cheapest.offer_id == "MK@2027-07-09"
    assert r.saving_minor == 25_500 and r.tradeoffs == ["Es otro día: el 09/07."]
    assert r.label.startswith("Magic Kingdom (1 día)")  # el nombre del proveedor, no el texto libre de la persona


@pytest.mark.parametrize(("wanted", "offered", "match"), [
    ("Magic Kingdom", "Magic Kingdom (1 día)", True),
    ("magic  kingdom", "MAGIC KINGDOM", True),
    ("moma", "MoMA", True),
    ("Tour", "Tour por Manhattan", False),  # una sola palabra: solo igualdad exacta
    ("Kingdom Animal", "Animal Kingdom (1 día)", True),
    ("Epcot", "Magic Kingdom", False),
])
def test_coincidencia_de_actividades_deterministica(wanted, offered, match):
    assert same_activity(wanted, offered) is match


# ---------------------------------------------------------------- faltantes explícitos


def test_datos_faltantes_no_se_completan_por_inferencia(req, offers):
    r = one(req, offers, {"kind": "flight", "id": "f1", "origin": "EZE"})
    assert (r.verdict, r.reason, r.missing) == ("no_comparison", "missing_fields", ["destination", "date"])
    assert r.cheapest is None and r.saving_minor is None


def test_sin_precio_muestra_la_mejor_opcion_pero_no_da_veredicto(req, offers):
    r = one(req, offers, FLIGHT)
    assert (r.verdict, r.reason, r.missing) == ("no_comparison", "missing_price", ["price_minor"])
    assert r.cheapest.cost_minor == 465_000 and r.baseline_minor is None


def test_codigos_de_ciudad_de_los_links_valen_como_sus_aeropuertos(req, offers):
    metro = one(req, offers, {**FLIGHT, "origin": "BUE", "destination": "ORL", "price_minor": 500_000})
    assert metro.verdict == "cheaper" and metro.cheapest.offer_id == "F02"
    back = one(req, offers, {"kind": "flight", "id": "f3", "origin": "NYC", "destination": "BUE", "date": "2027-07-20",
                             "price_minor": 600_000})
    assert back.cheapest is not None and back.label.startswith("Vuelo NYC a tu ciudad de origen")


def test_tramo_que_no_es_del_viaje_y_modulo_no_cotizado(req, offers):
    r = one(req, offers, {**FLIGHT, "destination": "MIA", "price_minor": 1})
    assert (r.verdict, r.reason, r.alerts[0].code) == ("no_comparison", "not_in_trip", "not_in_trip")
    no_flights = req.model_copy(update={"services": req.services.model_copy(update={"flights": False})})
    assert one(no_flights, offers, {**FLIGHT, "price_minor": 1}).reason == "module_not_quoted"


def test_fechas_fuera_del_viaje_y_estadias_superpuestas(req, offers):
    rep = run(req, offers, {**ORL, "price_minor": 1}, {**ORL, "id": "l9", "check_in": "2027-07-15",
                                                        "check_out": "2027-07-30", "price_minor": 1})
    assert [a.code for a in rep.items[0].alerts] == ["duplicated_stay"]
    assert [a.code for a in rep.items[1].alerts] == ["outside_trip", "duplicated_stay"]
    assert rep.items[1].reason == "no_offers"  # la búsqueda nunca cotizó esas fechas


# ---------------------------------------------------------------- monedas


def test_conversion_entera_half_up():
    assert to_usd_minor(150_000_00, "ARS", 1_650_00, None) == half_up_div(150_000_00 * 100, 1_650_00) == 9_091
    assert to_usd_minor(1_000_00, "EUR", None, 1_053_500) == 105_350
    assert to_usd_minor(1_00, "ARS", None, None) is None  # sin cotización: nunca se inventa
    assert pick_cross([{"moneda": "USD", "casa": "oficial", "venta": 1650}, {"moneda": "EUR", "casa": "oficial",
                                                                          "venta": 1738.3296}]) == {
        "eur_usd_ppm": 1053533, "brl_usd_ppm": None}


def test_plan_en_pesos_y_euros_se_compara_en_dolares_y_conserva_la_moneda_original(req, offers):
    fx = FxUsed(ars_cents_per_usd=1_650_00, eur_usd_ppm=1_053_500)
    ars = one(req, offers, {**FLIGHT, "price_minor": 9_900_000_00, "currency": "ARS"}, fx=fx)
    assert (ars.original_minor, ars.currency, ars.baseline_minor) == (9_900_000_00, "ARS", 600_000)
    assert ars.verdict == "cheaper" and ars.saving_minor == 135_000
    eur = one(req, offers, {**FLIGHT, "price_minor": 4_000_00, "currency": "EUR"}, fx=fx)
    assert eur.baseline_minor == 421_400 and eur.reason == "plan_is_cheapest"
    down = one(req, offers, {**FLIGHT, "price_minor": 1, "currency": "EUR"}, fx=FxUsed(ars_cents_per_usd=1))
    assert (down.verdict, down.reason) == ("no_comparison", "fx_unavailable")


def test_un_plan_en_dolares_no_consulta_ninguna_cotizacion():
    def boom(_):
        raise AssertionError("no debería salir a la red")

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(boom)) as client:
            plan = Plan.model_validate({"items": [FLIGHT]})
            assert await plan_fx(plan, client, MemoryCache()) is None

    asyncio.run(go())


def test_cotizacion_caida_deja_la_moneda_sin_tasa():
    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(503))) as client:
            plan = Plan.model_validate({"items": [{**FLIGHT, "currency": "EUR"}, {**ORL, "currency": "ARS"}]})
            fx = await plan_fx(plan, client, MemoryCache())
            assert fx is not None and fx.ars_cents_per_usd is None and fx.eur_usd_ppm is None

    asyncio.run(go())


# ---------------------------------------------------------------- contrato y seguridad


@pytest.mark.parametrize("link", [
    "http://www.booking.com/hotel/us/x.html",  # sin TLS
    "javascript:alert(1)",
    "https://127.0.0.1/x", "https://[::1]/x", "https://10.0.0.8/x", "https://169.254.169.254/latest/meta-data",
    "https://localhost/x", "https://intranet.local/x", "https://user:pass@booking.com/x", "https://nodot/x",
    "https://booking.com/" + "a" * 2100, "https://booking.com/a\nb",
])
def test_links_inseguros_se_rechazan(link):
    with pytest.raises(ValidationError):
        Plan.model_validate({"items": [{**FLIGHT, "link": link}]})


def test_campos_de_mas_o_fuera_de_rango_se_rechazan():
    for bad in ({**FLIGHT, "admin": True}, {**FLIGHT, "price_minor": -1}, {**FLIGHT, "currency": "BRL"},
                {**ORL, "rating": 11}, {**MK, "name": "<script>"}, {**FLIGHT, "id": "A B"}):
        with pytest.raises(ValidationError):
            Plan.model_validate({"items": [bad]})
    with pytest.raises(ValidationError):
        Plan.model_validate({"items": []})


def test_determinismo_y_precio_o_estado_no_cambian_las_opciones(req, offers):
    a = run(req, offers, {**FLIGHT, "price_minor": 500_000}, {**ORL, "price_minor": 250_000})
    assert a == run(req, offers, {**FLIGHT, "price_minor": 500_000}, {**ORL, "price_minor": 250_000})
    b = run(req, offers, {**FLIGHT, "price_minor": 470_000, "status": "booked"}, {**ORL, "price_minor": 1})
    assert [r.cheapest for r in a.items] == [r.cheapest for r in b.items]


# ---------------------------------------------------------------- explicación


def test_hechos_sin_texto_libre_de_la_persona_y_respaldo_fiel(req, offers):
    rep = run(req, offers, {**FLIGHT, "price_minor": 500_000, "airline": "Mi Aerolinea Secreta",
                            "link": "https://www.despegar.com.ar/vuelos/privado"},
              {**MK, "name": "Magic Kingdom", "price_minor": 120_000})
    facts = build_facts(rep, req.pax)
    dumped = facts.model_dump_json()
    assert "Secreta" not in dumped and "despegar" not in dumped
    text = fallback_text(facts)
    assert "USD 350.00" in text and "USD 605.00" in text  # ahorro por ítem y ahorro posible total
    assert audit_violations(text, facts) == []


@pytest.mark.parametrize(("text", "problem"), [
    ("Podés ahorrar USD 999.00 cambiando el vuelo.", "número ausente"),
    ("Cancelá gratis el vuelo y ahorrás USD 350.00.", "cancelación gratuita"),
    ("Che, conviene cambiar el vuelo.", "muletilla"),
    ("Mirá https://example.com para más detalles.", "enlace"),
])
def test_texto_del_llm_con_datos_inventados_se_rechaza(req, offers, text, problem):
    facts = build_facts(run(req, offers, {**FLIGHT, "price_minor": 500_000}), req.pax)
    assert any(problem in p for p in audit_violations(text, facts))


class FakeExplainer:
    model = "fake"

    def __init__(self, text):
        self.text, self.calls = text, 0

    async def write(self, body):
        self.calls += 1
        return self.text


def test_texto_valido_se_cachea_y_el_inventado_cae_al_respaldo(req, offers):
    facts = build_facts(run(req, offers, {**FLIGHT, "price_minor": 500_000}), req.pax)

    async def go():
        cache = MemoryCache()
        good = FakeExplainer("Podés ahorrar USD 350.00 con otro vuelo del 08/07.")
        assert (await explain_audit(facts, cache, good)).source == "ai"
        assert (await explain_audit(facts, cache, good)).source == "ai" and good.calls == 1  # misma auditoría: caché
        bad = FakeExplainer("Ahorrás USD 1,234.00.")
        out = await explain_audit(facts, MemoryCache(), bad)
        assert out.source == "rules" and out.text == fallback_text(facts)

    asyncio.run(go())


# ---------------------------------------------------------------- API


def test_endpoint_solo_del_duenio_con_busqueda_terminada_y_sin_consultas_pagas(api):
    async def go():
        uid = str(uuid.uuid4())
        rid = (await api.post("/v1/runs", json={"trip_request": TRIP, "user_id": uid, "trigger": False})).json()["run_id"]
        body = {"uid": uid, "plan": {"items": [{**FLIGHT, "price_minor": 500_000}]}}
        assert (await api.post(f"/v1/runs/{rid}/benchmark", json=body)).status_code == 409  # todavía corre
        assert (await api.post(f"/v1/runs/{rid}/run-all")).json()["status"] == "done"
        other = {**body, "uid": str(uuid.uuid4())}
        assert (await api.post(f"/v1/runs/{rid}/benchmark", json=other)).status_code == 404
        r = await api.post(f"/v1/runs/{rid}/benchmark", json=body)
        assert r.status_code == 200
        out = r.json()
        assert out["items"][0]["verdict"] == "cheaper" and out["items"][0]["saving_minor"] == 35_000
        assert out["explanation"]["source"] == "rules" and "USD 350.00" in out["explanation"]["text"]
        # re-auditar con otro precio y estado: mismas opciones, sin pedir nada a ningún proveedor
        booked = {**body, "plan": {"items": [{**FLIGHT, "price_minor": 470_000, "status": "booked"}]}}
        again = (await api.post(f"/v1/runs/{rid}/benchmark", json=booked)).json()
        assert again["items"][0]["cheapest"] == out["items"][0]["cheapest"]
        bad = {**body, "plan": {"items": [{**FLIGHT, "link": "https://169.254.169.254/"}]}}
        assert (await api.post(f"/v1/runs/{rid}/benchmark", json=bad)).status_code == 422

    asyncio.run(go())


def test_endpoint_con_limite_por_persona(api):
    from app.api.main import app
    from app.services.ratelimit import SlidingWindow

    async def go():
        app.state.benchmark_limit = SlidingWindow(1, 3600)
        uid = str(uuid.uuid4())
        rid = (await api.post("/v1/runs", json={"trip_request": TRIP, "user_id": uid, "trigger": False})).json()["run_id"]
        await api.post(f"/v1/runs/{rid}/run-all")
        body = {"uid": uid, "plan": {"items": [FLIGHT]}}
        assert (await api.post(f"/v1/runs/{rid}/benchmark", json=body)).status_code == 200
        assert (await api.post(f"/v1/runs/{rid}/benchmark", json=body)).status_code == 429

    asyncio.run(go())


# ---------------------------------------------------------------- todo el catálogo

_CITY = re.compile(r"\('([A-Z]{3})', '((?:[^']|'')+)', '(?:[^']|'')+', '[a-z_]+', '[^']+', '\{([A-Z,]+)\}', "
                   r"(-?\d+(?:\.\d+)?), (-?\d+(?:\.\d+)?)")


def catalog_cities() -> dict[str, CityPlan]:
    out: dict[str, CityPlan] = {}
    for path in sorted((Path(__file__).parents[2] / "supabase" / "migrations").glob("*.sql")):
        for code, name, airports, lat, lon in _CITY.findall(path.read_text("utf-8")):
            out[code] = CityPlan(code=code, name=name.replace("''", "'"), airports=airports.split(","), lat=float(lat),
                                 lon=float(lon), min_nights=3, max_nights=3)
    return out


def test_el_catalogo_se_lee_entero():
    cities = catalog_cities()
    assert len(cities) >= 32
    assert {"NYC", "ORL", "LAX", "SFO", "MAD", "BCN", "IBZ", "TFE", "AMS", "BRG", "BAR", "SMA", "RIO", "SSA"} <= set(cities)


@pytest.mark.parametrize("code", sorted(catalog_cities()))
def test_auditoria_en_cada_destino_del_catalogo(code):
    """Datos simulados (determinísticos) para un viaje de 3 noches a cada ciudad, con el plan en las 3 monedas: el
    tramo de ida, el alojamiento y una actividad se comparan sin errores, con husos y monedas de cada región."""
    city = catalog_cities()[code]
    first = date(2027, 3, 10)
    req = TripRequest(origin_airports=["EZE"], cities=[city], first_checkin_from=first, first_checkin_to=first,
                      total_nights_min=3, total_nights_max=3, pax=2, budget_minor=10**8)
    provider = SyntheticProvider(req)
    offers = asyncio.run(collect_offers(build_query_plan(req, generate_skeletons(req)), provider))
    outbound = next(f for f in offers.flights if f.destination in city.airports)
    activity = offers.activities[0] if offers.activities else None
    items = [
        {"kind": "flight", "id": "f", "origin": "EZE", "destination": outbound.destination,
         "date": outbound.depart_at.date().isoformat(), "price_minor": 10**8, "currency": "ARS"},
        {"kind": "lodging", "id": "l", "city": code, "check_in": first.isoformat(),
         "check_out": (first + timedelta(days=3)).isoformat(), "price_minor": 10**6, "currency": "EUR",
         "lodging_type": "rental"},
        *([{"kind": "activity", "id": "a", "city": code, "name": activity.name, "price_minor": 10**5}] if activity else []),
    ]
    rep = run(req, offers, *items, fx=FxUsed(ars_cents_per_usd=1_650_00, eur_usd_ppm=1_053_500))
    flight, lodging = rep.items[0], rep.items[1]
    assert flight.cheapest is not None and flight.verdict in {"cheaper", "keep", "better"}
    assert lodging.cheapest is not None and lodging.baseline_minor == 1_053_500  # EUR 10,000.00 a 1,0535
    assert (any(a.code == "rental_not_legal" for a in lodging.alerts)
            is (not SEED_RULES.rental_allowed(code, 3)))  # la norma de cada ciudad, sin hardcodear una región
    if activity:
        assert rep.items[2].cheapest is not None
    assert audit_violations(fallback_text(build_facts(rep, 2)), build_facts(rep, 2)) == []
