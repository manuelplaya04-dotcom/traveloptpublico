import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { stopsSummary } from "@/lib/flightDetail";
import { fmtDay, fmtTime, MISSING_DATE } from "@/lib/format";
import { parseFlightOffers } from "@/lib/offers";

// Forma exacta que guarda el motor (model_dump con exclude_none) para una oferta real de Google Flights.
const REAL = {
  kind: "flight", id: "serpapi_google_flights:6ab7", provider: "serpapi_google_flights", origin: "MCO", destination: "LGA",
  depart_at: "2027-01-15T10:01:00", arrive_at: "2027-01-15T16:27:00", depart_utc: "2027-01-15T15:01:00Z",
  arrive_utc: "2027-01-15T21:27:00Z", duration_min: 386, stops: 1, carrier: "F9",
  segments: [{ flight_number: "F9 1241", airline: "Frontier", origin: "MCO", destination: "ATL" },
    { flight_number: "F9 3458", airline: "Frontier", origin: "ATL", destination: "LGA" }],
  layovers: [{ airport: "ATL", name: "Hartsfield-Jackson Atlanta International Airport", duration_min: 142 }],
  price_per_pax_minor: 9900, included_bags: 0, bag_fee_minor: 0, bag_fee_known: true, seats_available: 9,
  deeplink: "https://www.google.com/travel/flights",
};
const FIXTURE = JSON.parse(readFileSync(resolve(process.cwd(), "..", "engine/fixtures/orlando_nyc_5pax/flights.json"), "utf8"));

describe("frontera de datos: ofertas de vuelo", () => {
  it("la oferta real y las del caso de prueba (sin detalle, guardadas antes) pasan completas", () => {
    expect(parseFlightOffers([REAL])[0]).toMatchObject({ segments: REAL.segments, layovers: REAL.layovers, carrier: "F9" });
    const old = parseFlightOffers(FIXTURE);
    expect(old).toHaveLength(FIXTURE.length);
    expect(old.every((o) => o.segments === null && o.layovers === null)).toBe(true);
  });

  it("sin lo imprescindible la oferta se descarta en vez de romper la vista", () => {
    const broken = [{ ...REAL, depart_at: undefined }, { ...REAL, arrive_at: "mañana" }, { ...REAL, origin: "eze" },
      { ...REAL, stops: -1 }, { ...REAL, price_per_pax_minor: 9.5 }, null, "x", 42, { id: "solo" }];
    expect(parseFlightOffers(broken)).toEqual([]);
  });

  it("lo opcional malformado queda como no informado, nunca deducido", () => {
    const [o] = parseFlightOffers([{
      ...REAL, segments: [{ airline: "Frontier" }], duration_min: -3, deeplink: 7, depart_utc: { x: 1 },
      layovers: [{ airport: "atl", name: "", duration_min: "142" }], extra: "<script>",
    }]);
    expect(o.segments).toBeNull();
    expect([o.duration_min, o.deeplink, o.depart_utc]).toEqual([null, null, null]);
    expect(o.layovers).toEqual([{ airport: null, name: null, duration_min: null }]);
    expect(stopsSummary(o)).toBe("1 escala (aeropuerto no informado)");
    expect(o).not.toHaveProperty("extra");
  });

  it("escalas que no coinciden con la cantidad informada no se muestran", () => {
    const [o] = parseFlightOffers([{ ...REAL, stops: 2 }]);
    expect(o.layovers).toBeNull();
    expect(stopsSummary(o)).toBe("2 escalas (aeropuerto no informado)");
  });

  it("fechas y horas ausentes o inválidas se muestran como no informadas sin lanzar", () => {
    for (const bad of [undefined, null, "", "mañana", "2027-13-45"]) expect(fmtDay(bad), String(bad)).toBe(MISSING_DATE);
    expect(fmtDay("2027-07-08")).toMatch(/jul/);
    expect([fmtTime(undefined), fmtTime("2027-07-08"), fmtTime("2027-07-08T21:40:00")]).toEqual(["--:--", "--:--", "21:40"]);
  });
});

describe("frontera de datos: clima, traslados y actividades", () => {
  const day = { city: "ORL", date: "2027-07-09", tmax_c: 33.5, heavy_rain_prob: 0.2, source: "open_meteo_climatology" };
  const quote = { id: "t1", provider: "p", city: "ORL", mode: "car_rental", per_day_minor: 5000, per_trip_minor: 0, trips: 0,
    fixed_minor: 0, tax_bps: 1200, deeplink: null };
  const act = { id: "a1", provider: "p", city: "ORL", activity_key: "MK", name: "Magic Kingdom", date: "2027-07-09",
    price_per_pax_minor: 15900, outdoor: true, slots: 2, deeplink: "https://x.example" };

  it("lo válido pasa entero (con campos extra) y lo que haría lanzar al formatear se descarta", async () => {
    const { parseActivities, parseTransport, parseWeather } = await import("@/lib/offers");
    expect(parseWeather([{ ...day, extra: 1 }])).toEqual([{ ...day, extra: 1 }]);
    expect(parseWeather([{ ...day, tmax_c: null }, { ...day, heavy_rain_prob: 1.4 }, { ...day, date: "9/7" },
      { ...day, tmax_c: Number.NaN }])).toEqual([]);
    expect(parseTransport([quote, { ...quote, mode: "teleport" }, { ...quote, per_day_minor: -1 }])).toEqual([quote]);
    expect(parseActivities([act, { ...act, slots: 3 }, { ...act, price_per_pax_minor: "15900" }])).toEqual([act]);
    expect(parseActivities([{ ...act, deeplink: 42 }])[0].deeplink).toBeNull();
  });
});
