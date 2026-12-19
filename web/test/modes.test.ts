import { describe, expect, it } from "vitest";
import { budgetSummary } from "../lib/budget";
import { tripRequestSchema } from "../lib/contracts";
import { fmtLocal } from "../lib/money";
import {
  activeFilters, budgetFields, buildTripRequest, DEFAULT_CONSTRAINTS, FORM_PREFS_KEY, GOLDEN, initialState, loadFormPrefs,
  saveFormPrefs, standardConditions, validate,
} from "../lib/onboarding";
import { visibleSteps, ONBOARDING_TOUR } from "../lib/tour";

const ALL = { flights: true, lodging: true, activities: true };
const store = (raw: string | null) => ({ getItem: (k: string) => (k === FORM_PREFS_KEY ? raw : null) });
const usd = (minor: number) => `USD ${(minor / 100).toFixed(2)}`;

describe("presupuesto: alcance y moneda", () => {
  it("vacío es sin presupuesto (null, no 0) y no es un error; cero o negativo sí", () => {
    expect(budgetFields({ ...GOLDEN, budget: null })).toEqual({ budget_minor: null });
    expect(validate({ ...GOLDEN, budget: null }, "2026-11-01").dates).toEqual([]);
    for (const bad of [0, -5, NaN]) {
      expect(validate({ ...GOLDEN, budget: bad }, "2026-11-01").dates).toContain("Indicá un presupuesto mayor a cero.");
    }
  });

  it("USD total deja el pedido igual que siempre; por persona multiplica por viajeros en centavos", () => {
    expect(budgetFields({ ...GOLDEN, budget: 21000 })).toEqual({ budget_minor: 2_100_000 });
    expect(budgetFields({ ...GOLDEN, budget: 4000, budgetScope: "per_person", pax: 5 })).toEqual({
      budget_minor: 2_000_000, budget: { amount_minor: 400_000, currency: "USD", scope: "per_person" },
    });
  });

  it("otra moneda la convierte el motor: el navegador no inventa una tasa", () => {
    const req = buildTripRequest({ ...GOLDEN, budget: 7_000_000, budgetCurrency: "ARS", budgetScope: "per_person" });
    expect(req.budget_minor).toBeNull();
    expect(req.budget).toEqual({ amount_minor: 700_000_000, currency: "ARS", scope: "per_person" });
    expect(tripRequestSchema.safeParse(req).success).toBe(true);
  });

  it("una corrida vieja sin campos de presupuesto se lee igual (por omisión null)", () => {
    const old = buildTripRequest(GOLDEN) as Record<string, unknown>;
    delete old.budget_minor;
    const parsed = tripRequestSchema.parse(old);
    expect(parsed.budget_minor).toBeNull();
    expect(parsed.budget).toBeUndefined();
  });

  it("resume el presupuesto cargado sin inventar cifras", () => {
    expect(budgetSummary({ budget_minor: 2_100_000, budget: null }, usd)).toBeNull();
    expect(budgetSummary({ budget_minor: 1_869_658, budget: { amount_minor: 700_000_000, currency: "ARS", scope: "per_person" } }, usd))
      .toBe("Tu presupuesto: ARS 7.000.000 por persona (USD 18696.58 para el viaje, al dólar tarjeta del día de la búsqueda).");
    expect(fmtLocal(1_800_050, "EUR")).toBe("EUR 18.000,50");
    expect(fmtLocal(-1, "BRL")).toBeNull();
  });
});

describe("filtros heredados de A medida", () => {
  it("sin cambios no hay filtros; null y false no cuentan como filtro", () => {
    expect(activeFilters(DEFAULT_CONSTRAINTS, ALL)).toEqual([]);
    expect(activeFilters({ ...DEFAULT_CONSTRAINTS, require_kitchen: false }, ALL)).toEqual([]);
  });

  it("lista cada filtro activo, solo de los módulos que se cotizan", () => {
    const c = { ...DEFAULT_CONSTRAINTS, max_stops: 0, earliest_departure_hour: 6, min_bathrooms: 3, require_kitchen: true };
    expect(activeFilters(c, ALL).map((f) => f.label)).toEqual([
      "Solo vuelos directos", "Salir desde las 6:00", "Al menos 3 baños", "Alojamiento con cocina",
    ]);
    expect(activeFilters(c, { flights: false, lodging: true, activities: true }).map((f) => f.key))
      .toEqual(["min_bathrooms", "require_kitchen"]);
  });

  it("las condiciones estándar se dicen en palabras", () => {
    expect(standardConditions(ALL)).toEqual(["hasta 1 escala por tramo", "1 valija despachada por persona", "al menos 2 baños para el grupo"]);
    expect(standardConditions({ flights: false, lodging: false, activities: true })).toEqual([]);
  });
});

describe("preferencias guardadas", () => {
  it("un guardado viejo, parcial o roto vuelve a A medida en USD total sin excepciones", () => {
    const defaults = { mode: "custom", budgetCurrency: "USD", budgetScope: "total" };
    for (const raw of [null, "", "{", "null", "[]", "42", '{"budgetCurrency":"XYZ"}', '{"mode":"audit"}']) {
      expect(loadFormPrefs(store(raw))).toEqual(defaults);
    }
    expect(loadFormPrefs(store('{"budgetScope":"per_person"}'))).toEqual({ ...defaults, budgetScope: "per_person" });
    expect(loadFormPrefs(store('{"mode":"quick","budgetCurrency":"ARS","extra":1}')))
      .toEqual({ mode: "quick", budgetCurrency: "ARS", budgetScope: "total" });
    expect(loadFormPrefs(null)).toEqual(defaults);
    expect(loadFormPrefs({ getItem: () => { throw new Error("bloqueado"); } })).toEqual(defaults);
  });

  it("guardar no rompe si el almacenamiento falla, y lo guardado se vuelve a leer", () => {
    let saved = "";
    saveFormPrefs({ setItem: (_k, v) => { saved = v; } }, { mode: "quick", budgetCurrency: "BRL", budgetScope: "per_person" });
    expect(loadFormPrefs(store(saved))).toEqual({ mode: "quick", budgetCurrency: "BRL", budgetScope: "per_person" });
    expect(() => saveFormPrefs({ setItem: () => { throw new Error("lleno"); } }, loadFormPrefs(null))).not.toThrow();
  });

  it("el estado inicial toma la moneda y el alcance recordados", () => {
    const s = initialState("2026-11-01", { budgetCurrency: "EUR", budgetScope: "per_person" });
    expect([s.budgetCurrency, s.budgetScope, s.constraints]).toEqual(["EUR", "per_person", DEFAULT_CONSTRAINTS]);
  });
});

describe("recorrido guiado", () => {
  it("saltea los pasos cuyo elemento no está o está plegado", () => {
    const shown = { getClientRects: () => ({ length: 1 }) } as unknown as Element;
    const hidden = { getClientRects: () => ({ length: 0 }) } as unknown as Element;
    const steps = visibleSteps(ONBOARDING_TOUR, (t) => (t === "services" ? hidden : t === "stepper" ? null : shown));
    expect(steps.map((s) => s.target)).toEqual(["destinations"]);
  });
});
