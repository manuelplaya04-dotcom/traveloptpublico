"""Presupuesto con alcance y moneda, referencia blanda en el optimizador y explicación de "fuera de presupuesto"."""
import asyncio
import json
import uuid
from pathlib import Path

import httpx
import pytest
from pydantic import ValidationError

from app.domain.models import BudgetInput, Services, TripRequest
from app.explain.budget import (BudgetFacts, budget_violations, compute_facts, explain_budget, fallback_text,
                                module_costs)
from app.optimizer.solver import optimize
from app.services.budget import BudgetFxUnavailable, BudgetOutOfRange, resolve_budget
from app.services.cache import MemoryCache
from app.services.fx import half_up_div
from app.services.http import BREAKERS

TRIP = json.loads((Path(__file__).parents[1] / "fixtures/orlando_nyc_5pax/trip_request.json").read_text("utf-8"))
DOLARES = [{"casa": c, "venta": v, "fechaActualizacion": "2026-12-19T15:00:00.000Z"}
           for c, v in (("oficial", 1440), ("bolsa", 1475.5), ("tarjeta", 1872))]
COTIZACIONES = [{"moneda": "USD", "casa": "oficial", "venta": 1650}, {"moneda": "EUR", "casa": "oficial", "venta": 1738.3296},
                {"moneda": "BRL", "casa": "oficial", "venta": 300}]


@pytest.fixture(autouse=True)
def _fresh(monkeypatch):
    """Sin esperas reales (reintentos y limitador de dolarapi) y con el corte de circuito cerrado, como en test_fx."""
    async def no_sleep(_):
        return None

    monkeypatch.setattr(asyncio, "sleep", no_sleep)
    BREAKERS.clear()
    yield
    BREAKERS.clear()


def dolarapi(request: httpx.Request) -> httpx.Response:
    return httpx.Response(200, json=DOLARES if request.url.path.endswith("/dolares") else COTIZACIONES)


def with_budget(req: TripRequest, amount_minor: int, currency: str = "USD", scope: str = "total") -> TripRequest:
    return req.model_copy(update={"budget": BudgetInput(amount_minor=amount_minor, currency=currency, scope=scope)})


def resolve(req: TripRequest, handler) -> TripRequest:
    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await resolve_budget(req, client, MemoryCache())
    return asyncio.run(go())


def offline(_: httpx.Request) -> httpx.Response:
    raise AssertionError("no debería salir a la red")


# ---------------------------------------------------------------- contrato


def test_un_pedido_guardado_sin_presupuesto_ni_alcance_se_lee_igual():
    old = {k: v for k, v in TRIP.items() if k != "budget_minor"}
    req = TripRequest.model_validate(old)
    assert req.budget_minor is None and req.budget is None  # sin dato = sin presupuesto, nunca 0 ni un supuesto
    assert TripRequest.model_validate(TRIP).budget_minor == 2_100_000


@pytest.mark.parametrize("bad", [{"amount_minor": 0}, {"amount_minor": -100}, {"amount_minor": 100, "currency": "JPY"},
                                 {"amount_minor": 100, "scope": "por_pareja"}, {"amount_minor": 100, "extra": 1}])
def test_presupuesto_invalido_se_rechaza(bad):
    with pytest.raises(ValidationError):
        BudgetInput.model_validate(bad)


# ---------------------------------------------------------------- conversión al crear la corrida


def test_en_dolares_no_consulta_nada_y_por_persona_multiplica_por_los_viajeros(req):
    assert resolve(req, offline) is req  # sin presupuesto cargado: queda el que vino
    assert resolve(with_budget(req, 2_000_000), offline).budget_minor == 2_000_000
    assert resolve(with_budget(req, 400_000, scope="per_person"), offline).budget_minor == 2_000_000  # 5 × USD 4,000


def test_pesos_al_dolar_tarjeta_y_euros_y_reales_al_cruce_oficial(req):
    ars = resolve(with_budget(req, 7_000_000_00, "ARS", "per_person"), dolarapi).budget_minor
    assert ars == half_up_div(7_000_000_00 * 5 * 100, 1872_00) == 1_869_658  # un único redondeo, sobre el total
    assert resolve(with_budget(req, 18_000_00, "EUR"), dolarapi).budget_minor == half_up_div(18_000_00 * 1_053_533, 10**6)
    assert resolve(with_budget(req, 100_000_00, "BRL"), dolarapi).budget_minor == 1_818_180  # 300 / 1650 = 0,181818


def test_sin_cotizacion_es_un_error_explicito_y_un_monto_gigante_tambien(req):
    with pytest.raises(BudgetFxUnavailable):
        resolve(with_budget(req, 1_000_00, "BRL"), lambda _: httpx.Response(503))
    with pytest.raises(BudgetOutOfRange):
        resolve(with_budget(req, 10**13, "USD", "per_person"), offline)


# ---------------------------------------------------------------- optimizador: referencia blanda


def test_sin_presupuesto_todo_entra_y_el_optimo_no_cambia(req, offers):
    free = optimize(req.model_copy(update={"budget_minor": None}), offers)
    assert (free.status, free.budget_gap_minor, free.itineraries[0].total_minor) == ("ok", 0, 2_008_362)
    assert all(it.within_budget for it in free.itineraries)


def test_el_presupuesto_no_descarta_opciones_solo_informa_la_diferencia_exacta(req, offers):
    tight = optimize(req.model_copy(update={"budget_minor": 2_000_000}), offers)
    assert tight.status == "over_budget" and tight.budget_gap_minor == 8_362  # USD 83.62
    assert tight.itineraries[0].total_minor == 2_008_362  # el mismo óptimo: el presupuesto no es una restricción
    costs = module_costs(tight.itineraries[0])
    assert costs == {"vuelos": 1_048_500, "alojamiento": 355_662, "actividades": 508_000, "traslados": 96_200}
    assert sum(costs.values()) == tight.itineraries[0].total_minor  # concilia al centavo


# ---------------------------------------------------------------- explicación


def facts_for(req, offers, budget_minor) -> BudgetFacts | None:
    r = req.model_copy(update={"budget_minor": budget_minor})
    res = optimize(r, offers)
    return asyncio.run(compute_facts(r, {"diagnostics": res.diagnostics, "stats": res.stats}, offers,
                                     asyncio.Semaphore(2)))


def test_hechos_exactos_del_ajuste_que_lo_destraba(req, offers):
    facts = facts_for(req, offers, 2_000_000)
    assert facts is not None and (facts.best_total, facts.over_by) == ("USD 20,083.62", "USD 83.62")
    first = facts.adjustments[0]
    assert (first.change, first.best_total, first.saving, first.fits) == (
        "el viaje sin actividades", "USD 15,003.62", "USD 5,080.00", True)
    bath = next(a for a in facts.adjustments if a.change.startswith("baños mínimos"))
    assert (bath.change, bath.best_total, bath.fits) == ("baños mínimos en 1 (en vez de 2)", "USD 19,431.12", True)
    text = fallback_text(facts)
    assert text.startswith("El viaje más barato que cumple todas tus condiciones cuesta USD 20,083.62 y se pasa de tu "
                           "presupuesto por USD 83.62.")
    assert "Con el viaje sin actividades, el total baja a USD 15,003.62 y entra." in text
    assert budget_violations(text, facts) == []  # la plantilla pasa el mismo control que el LLM
    assert facts == facts_for(req, offers, 2_000_000)  # determinismo


def test_si_ningun_ajuste_alcanza_dice_cuanto_sigue_faltando(req, offers):
    facts = facts_for(req, offers, 1_500_000)
    assert facts is not None and not any(a.fits for a in facts.adjustments)
    assert "Con el viaje sin actividades, el total baja a USD 15,003.62, pero sigue USD 3.62 por encima." in \
        fallback_text(facts)


def test_sin_presupuesto_o_dentro_de_el_no_hay_nada_que_explicar(req, offers):
    assert facts_for(req, offers, None) is None
    assert facts_for(req, offers, 2_100_000) is None


def test_sin_actividades_cotizadas_no_se_ofrece_sacarlas_ni_se_las_nombra(req, offers):
    r = req.model_copy(update={"services": Services(flights=True, lodging=True, activities=False)})
    facts = facts_for(r, offers, 1_000_000)
    assert facts is not None and "actividades" not in facts.quoted
    assert all("actividades" not in a.change for a in facts.adjustments)
    assert "menciona un módulo no cotizado: actividades" in budget_violations(
        f"Cuesta {facts.best_total}; sacá las actividades.", facts)


class FakeExplainer:
    model = "fake"

    def __init__(self, text):
        self.text, self.calls = text, 0

    async def write(self, body):
        self.calls += 1
        assert "presupuesto" in body["systemInstruction"]["parts"][0]["text"]
        return self.text


def test_texto_del_llm_controlado_cacheado_y_con_respaldo(req, offers):
    r = req.model_copy(update={"budget_minor": 2_000_000})
    res = optimize(r, offers)
    summary = {"diagnostics": res.diagnostics, "stats": res.stats, "result_status": res.status}

    async def go():
        cache = MemoryCache()

        async def load():
            return offers

        good = FakeExplainer("Cuesta USD 20,083.62 y se pasa por USD 83.62: sin actividades baja a USD 15,003.62 y entra.")
        assert (await explain_budget("r1", r, summary, load, cache, asyncio.Semaphore(2), good)).source == "ai"
        again = await explain_budget("r1", r, summary, load, cache, asyncio.Semaphore(2), good)
        assert again.source == "ai" and good.calls == 1
        invented = FakeExplainer("Con USD 19,000.00 te alcanza.")
        out = await explain_budget("r2", r, summary, load, MemoryCache(), asyncio.Semaphore(2), invented)
        assert out.source == "rules" and out.text == fallback_text(out.facts)

    asyncio.run(go())


# ---------------------------------------------------------------- API


def test_api_fija_el_presupuesto_por_persona_y_explica_el_desvio(api):
    async def go():
        uid = str(uuid.uuid4())
        trip = {**TRIP, "budget_minor": None, "budget": {"amount_minor": 400_000, "currency": "USD", "scope": "per_person"}}
        rid = (await api.post("/v1/runs", json={"trip_request": trip, "user_id": uid, "trigger": False})).json()["run_id"]
        from app.api.main import app
        stored = await app.state.repo.get_run(rid)
        assert stored.request.budget_minor == 2_000_000 and stored.request.budget.scope == "per_person"
        assert (await api.post(f"/v1/runs/{rid}/run-all")).json()["status"] == "done"
        r = await api.get(f"/v1/runs/{rid}/explanation", params={"uid": uid})
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["kind"] == "budget" and body["source"] == "rules" and "USD 83.62" in body["text"]
        assert (await api.get(f"/v1/runs/{rid}/explanation", params={"uid": str(uuid.uuid4())})).status_code == 404
        share = (await api.post(f"/v1/runs/{rid}/share", json={"uid": uid})).json()["token"]
        shared = (await api.get(f"/v1/shares/{share}")).json()["request"]
        assert "budget" not in shared and "budget_minor" not in shared  # el presupuesto no se comparte

    asyncio.run(go())


def test_api_viaje_dentro_del_presupuesto_no_tiene_explicacion(api):
    async def go():
        uid = str(uuid.uuid4())
        rid = (await api.post("/v1/runs", json={"trip_request": TRIP, "user_id": uid, "trigger": False})).json()["run_id"]
        await api.post(f"/v1/runs/{rid}/run-all")
        assert (await api.get(f"/v1/runs/{rid}/explanation", params={"uid": uid})).status_code == 409

    asyncio.run(go())


def test_api_sin_cotizacion_no_crea_la_corrida(api):
    from app.api.main import app

    async def go():
        app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(503)))
        trip = {**TRIP, "budget": {"amount_minor": 15_000_000_00, "currency": "ARS"}}
        r = await api.post("/v1/runs", json={"trip_request": trip, "user_id": str(uuid.uuid4()), "trigger": False})
        assert r.status_code == 503 and r.json()["detail"]["code"] == "budget_fx_unavailable"

    asyncio.run(go())
