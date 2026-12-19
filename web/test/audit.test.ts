import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  fmtOriginal, loadAuditPlan, newDraft, parseAmount, parseReport, planItemSchema, saveAuditPlan, toPlan, toPlanItem,
  tripLegs, tripStays, validatePlan, withLink, type Draft,
} from "../lib/audit";
import { CATALOG_SNAPSHOT } from "../lib/catalog.snapshot";
import { ALL_SERVICES } from "../lib/contracts";
import { parsePlanLink, publicHttpsUrl } from "../lib/planLink";

const root = resolve(__dirname, "../..");
const TRIP = { origin: "EZE", departDate: "2027-07-08", cities: [{ code: "ORL", nights: 8 }, { code: "NYC", nights: 4 }] };

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() { return m.size; }, clear: () => m.clear(), key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k),
    ...Object.fromEntries([]),
  } as Storage;
}
// Object.keys(storage) lista las claves en el navegador; en el doble de pruebas se exponen igual.
function storageWithKeys(): Storage {
  const s = memoryStorage();
  return new Proxy(s, { ownKeys: () => Array.from({ length: s.length }, (_, i) => s.key(i)!),
    getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) });
}

describe("links: lectura local y determinística", () => {
  it("Google Flights trae origen, destino y fecha; nunca un precio", () => {
    const r = parsePlanLink("https://www.google.com/travel/flights?q=Flights%20from%20EZE%20to%20MCO%20on%202027-07-08");
    expect(r).toMatchObject({ ok: true, kind: "flight", site: "Google Flights",
      fields: { origin: "EZE", destination: "MCO", date: "2027-07-08" } });
    if (r.ok) expect(r.missing).toEqual(["price"]);
  });

  it.each([
    ["https://www.skyscanner.com.ar/transporte/vuelos/eze/mco/270708/?adultsv2=5", { origin: "EZE", destination: "MCO", date: "2027-07-08" }],
    ["https://www.kayak.com/flights/EZE,AEP-MCO/2027-07-08/2027-07-20", { origin: "EZE", destination: "MCO", date: "2027-07-08" }],
    ["https://www.despegar.com.ar/shop/flights/results/oneway/BUE/MCO/2027-07-08/5/0/0", { origin: "BUE", destination: "MCO", date: "2027-07-08" }],
  ])("vuelo de %s", (url, fields) => {
    expect(parsePlanLink(url)).toMatchObject({ ok: true, kind: "flight", fields });
  });

  it("Booking trae nombre (de la URL) y fechas; Airbnb marca alquiler; lo que no trae queda en null", () => {
    const b = parsePlanLink("https://www.booking.com/hotel/us/the-plaza.es.html?checkin=2027-07-16&checkout=2027-07-20&group_adults=5");
    expect(b).toMatchObject({ ok: true, kind: "lodging", fields: { name: "The Plaza.es", check_in: "2027-07-16",
      check_out: "2027-07-20", lodging_type: null } });
    const a = parsePlanLink("https://www.airbnb.com.ar/rooms/123?check_in=2027-07-16&check_out=2027-07-20&adults=5");
    expect(a).toMatchObject({ ok: true, kind: "lodging", fields: { lodging_type: "rental", name: null } });
    const noDates = parsePlanLink("https://www.airbnb.com/rooms/123");
    if (noDates.ok) expect(noDates.missing).toEqual(["check_in", "check_out", "price"]);
  });

  it("actividades de GetYourGuide y Viator, y fechas imposibles no se aceptan", () => {
    expect(parsePlanLink("https://www.getyourguide.com/orlando-l2/magic-kingdom-t12345/?date_from=2027-07-15"))
      .toMatchObject({ ok: true, kind: "activity", fields: { name: "Magic Kingdom", date: "2027-07-15" } });
    expect(parsePlanLink("https://www.viator.com/tours/Orlando/Kennedy-Space-Center/d663-1234"))
      .toMatchObject({ ok: true, kind: "activity", fields: { name: "Kennedy Space Center" } });
    expect(parsePlanLink("https://www.booking.com/hotel/us/x.html?checkin=2027-02-30")).toMatchObject({ fields: { check_in: null } });
  });

  it.each([
    "http://www.booking.com/hotel/us/x.html", "javascript:alert(1)", "https://127.0.0.1/x", "https://[::1]/x",
    "https://169.254.169.254/latest", "https://localhost/x", "https://intranet.local/x", "https://a:b@booking.com/x",
    "https://nodot/x", `https://booking.com/${"a".repeat(2100)}`,
  ])("rechaza %s sin pedir nada a la red", (url) => {
    expect(publicHttpsUrl(url)).toBeNull();
    expect(parsePlanLink(url).ok).toBe(false);
  });

  it("texto que no es URL, sitio desconocido y escapes rotos no rompen", () => {
    expect(parsePlanLink("hola")).toEqual({ ok: false, error: "invalid" });
    expect(parsePlanLink("http://x.com")).toEqual({ ok: false, error: "unsafe" });
    expect(parsePlanLink("https://www.unsitio.com/algo")).toEqual({ ok: false, error: "unsupported" });
    expect(parsePlanLink("https://www.booking.com/hotel/us/%E0%A4%A.html").ok).toBe(true); // sin nombre, sin excepción
  });
});

describe("montos con enteros", () => {
  it.each([
    ["1500", 150_000], ["1.500", 150_000], ["1,500.50", 150_050], ["1.500,5", 150_050], ["99,9", 9_990],
    ["USD 2.000", 200_000], ["150.000", 15_000_000], ["0", 0],
  ])("%s -> %d centavos", (raw, minor) => expect(parseAmount(raw)).toBe(minor));

  it.each(["", "abc", "1.5.5", "-10", "12,345,6", "1e5"])("%s no es un monto", (raw) => expect(parseAmount(raw)).toBeNull());

  it("la moneda original se muestra sin coma flotante", () => {
    expect(fmtOriginal(123_456_789, "ARS")).toBe("ARS 1.234.567");
    expect(fmtOriginal(123_456, "EUR")).toBe("EUR 1.234,56");
    expect(fmtOriginal(100, "USD")).toBeNull();
  });
});

describe("ciudades primero: pre-llenado desde el paso 1", () => {
  it("tramos y estadías salen del orden y las noches elegidas", () => {
    expect(tripStays(TRIP)).toEqual([
      { city: "ORL", check_in: "2027-07-08", check_out: "2027-07-16" },
      { city: "NYC", check_in: "2027-07-16", check_out: "2027-07-20" },
    ]);
    expect(tripLegs(TRIP)).toEqual([
      { origin: "EZE", destination: "MCO", date: "2027-07-08" },
      { origin: "MCO", destination: "JFK", date: "2027-07-16" },
      { origin: "JFK", destination: "EZE", date: "2027-07-20" },
    ]);
  });

  it("cada ítem nuevo toma el próximo tramo o estadía, y queda marcado como pre-llenado", () => {
    const f1 = newDraft("flight", TRIP, []);
    const f2 = newDraft("flight", TRIP, [f1]);
    expect([f1.destination, f2.destination]).toEqual(["MCO", "JFK"]);
    const l2 = newDraft("lodging", TRIP, [newDraft("lodging", TRIP, [])]);
    expect(l2).toMatchObject({ city: "NYC", check_in: "2027-07-16", prefilled: ["city", "check_in", "check_out"] });
    expect(newDraft("activity", TRIP, [])).toMatchObject({ city: "ORL", name: "" });
  });

  it("el link pisa solo lo que trae y avisa si es de otro tipo", () => {
    const d = newDraft("lodging", TRIP, []);
    const { draft, detected } = withLink(d, "https://www.airbnb.com/rooms/9?check_in=2027-07-09&check_out=2027-07-16");
    expect(detected).toEqual(["check_in", "check_out", "lodging_type"]);
    expect(draft).toMatchObject({ city: "ORL", check_in: "2027-07-09", lodging_type: "rental" });
    expect(withLink(d, "https://www.google.com/travel/flights?q=from%20EZE%20to%20MCO").error).toMatch(/otro tipo/);
    expect(withLink(d, "http://booking.com").error).toMatch(/https/);
  });
});

describe("borrador -> contrato del motor", () => {
  it("lo vacío viaja como null (faltante explícito) y el precio en centavos", () => {
    const d: Draft = { ...newDraft("flight", TRIP, []), price: "4.650", stops: "1" };
    expect(toPlanItem(d)).toMatchObject({ kind: "flight", origin: "EZE", price_minor: 465_000, stops: 1, airline: null,
      link: null, penalty_minor: null, status: "watching", currency: "USD" });
    const empty = toPlanItem({ ...newDraft("activity", { ...TRIP, cities: [] }, []) });
    expect(empty).toMatchObject({ city: null, name: null, date: null, price_minor: null });
    expect(planItemSchema.safeParse(empty).success).toBe(true);
  });

  it("la penalidad solo cuenta si está comprado", () => {
    const d = { ...newDraft("flight", TRIP, []), penalty: "100" };
    expect(toPlanItem(d).penalty_minor).toBeNull();
    expect(toPlanItem({ ...d, status: "booked" }).penalty_minor).toBe(10_000);
  });

  it("validación de la etapa 2: datos mal escritos y servicios apagados, no faltantes", () => {
    const ok = newDraft("lodging", TRIP, []);
    expect(validatePlan([ok], ALL_SERVICES)).toEqual([]);
    expect(validatePlan([], ALL_SERVICES)).toEqual(["Cargá al menos un ítem de tu plan."]);
    expect(validatePlan([{ ...ok, price: "mucho", check_out: "2027-07-01" }], ALL_SERVICES))
      .toEqual(["Ítem 1: revisá el precio, la salida."]);
    expect(validatePlan([{ ...ok, link: "http://x.com" }], ALL_SERVICES)).toEqual(["Ítem 1: revisá el link."]);
    expect(validatePlan([ok], { ...ALL_SERVICES, lodging: false })[0]).toMatch(/no vamos a cotizar/);
  });

  it("zod cubre todas las propiedades del contrato del motor (Plan.schema.json)", () => {
    const schema = JSON.parse(readFileSync(resolve(root, "contracts/Plan.schema.json"), "utf8"));
    for (const [kind, def] of [["flight", "FlightItem"], ["lodging", "LodgingItem"], ["activity", "ActivityItem"]] as const) {
      const option = planItemSchema.options.find((o) => o.shape.kind.value === kind)!;
      expect(Object.keys(option.shape).sort()).toEqual(Object.keys(schema.$defs[def].properties).sort());
    }
  });
});

describe("guardado local del plan", () => {
  it("se guarda por corrida, se valida al leer y se conservan solo los últimos 10", () => {
    const storage = storageWithKeys();
    const plan = toPlan([newDraft("flight", TRIP, [])]);
    for (let i = 0; i < 12; i++) saveAuditPlan(`run-${i}`, plan, storage);
    expect(loadAuditPlan("run-11", storage)).toEqual(plan);
    expect(storage.length).toBe(10);
    storage.setItem("travelopt:audit:roto", "{no es json");
    expect(loadAuditPlan("roto", storage)).toBeNull();
    storage.setItem("travelopt:audit:raro", JSON.stringify({ plan: { items: [{ kind: "flight", id: "x", admin: true }] } }));
    expect(loadAuditPlan("raro", storage)).toBeNull();
  });
});

describe("reporte del motor (frontera de datos)", () => {
  const item = { id: "f1", kind: "flight", label: "Vuelo", verdict: "cheaper", status: "watching", currency: "USD",
    baseline_minor: 500_000, cheapest: { offer_id: "F02", provider: "fixture", label: "AA", cost_minor: 465_000 } };
  const ok = { items: [item], totals: { plan_minor: 500_000, priced_items: 1, unpriced_items: 0, potential_saving_minor: 35_000 },
    explanation: { text: "x", source: "rules" } };

  it("acepta el reporte y completa listas ausentes", () => {
    expect(parseReport(ok)?.items[0]).toMatchObject({ tradeoffs: [], alerts: [], missing: [] });
  });

  it.each([null, {}, { ...ok, items: [{ ...item, verdict: "comprá ya" }] }, { ...ok, totals: { plan_minor: 1.5 } },
    { ...ok, explanation: { text: "x", source: "otro" } }])("payload incompleto o raro -> null (%#)", (bad) => {
    expect(parseReport(bad)).toBeNull();
  });
});

describe("todo el catálogo", () => {
  it.each(CATALOG_SNAPSHOT.map((c) => [c.code, c] as const))("%s: el plan pre-llenado cumple el contrato", (_code, city) => {
    const trip = { origin: "BUE", departDate: "2027-03-10", cities: [{ code: city.code, nights: city.defaultNights }] };
    const items = (["flight", "flight", "lodging", "activity"] as const).reduce<Draft[]>(
      (acc, kind) => [...acc, { ...newDraft(kind, trip, acc), price: "1.000", currency: "EUR" }], []);
    expect(items[0]).toMatchObject({ origin: "EZE", destination: city.airports[0] });
    expect(items[1]).toMatchObject({ origin: city.airports[0], destination: "EZE" });
    expect(validatePlan(items, ALL_SERVICES)).toEqual([]);
    const plan = toPlan(items);
    expect(plan.items[2]).toMatchObject({ city: city.code, price_minor: 100_000, currency: "EUR" });
  });
});
