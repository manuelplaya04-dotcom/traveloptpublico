import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseItineraries } from "@/lib/itineraries";

// Fila real: el itinerario óptimo del caso golden tal como lo arma el motor (itinerary_to_dict) y lo guarda en Postgres.
const GOLDEN = JSON.parse(readFileSync(new URL("./fixtures/golden-itinerary.json", import.meta.url), "utf8"));
const clone = () => structuredClone(GOLDEN);

describe("frontera de datos: itinerarios", () => {
  it("el itinerario real pasa completo (sin perder campos que la vista usa)", () => {
    const [row] = parseItineraries([GOLDEN]);
    expect(row.total_minor).toBe(2008362);
    expect(row.payload).toEqual(GOLDEN.payload); // looseObject: nada se recorta
  });

  it("vuelos ausentes (modo modular sin vuelos) es válido: lista vacía", () => {
    const r = clone();
    r.payload.flights = [];
    expect(parseItineraries([r])).toHaveLength(1);
  });

  it("un itinerario corrupto o incompleto se descarta en vez de romper la vista", () => {
    const mutations: ((r: typeof GOLDEN) => void)[] = [
      (r) => { delete r.payload.stays; },
      (r) => { r.payload.stays = []; },
      (r) => { r.payload.stays[0].check_in = "mañana"; },
      (r) => { r.payload.stays[0].check_out = r.payload.stays[0].check_in; },
      (r) => { r.payload.flights[0].offer.depart_at = null; },
      (r) => { delete r.payload.breakdown; },
      (r) => { r.payload.first_checkin = 20270708; },
      (r) => { r.payload.order = ["XXX"]; }, // ciudad sin estadía
      (r) => { r.total_minor += 1; }, // totales que no concilian
      (r) => { r.payload.breakdown.total_minor -= 1; },
      (r) => { r.payload.stays[0].lodging.units = "x"; },
    ];
    for (const [i, mutate] of mutations.entries()) {
      const r = clone();
      mutate(r);
      expect(parseItineraries([r]), `mutación ${i}`).toEqual([]);
    }
    for (const bad of [null, undefined, "x", 3, {}, [null], [{ rank: 1 }]]) expect(parseItineraries(bad)).toEqual([]);
  });

  it("las filas válidas quedan en orden de rank y las inválidas no arrastran a las demás", () => {
    const second = clone();
    second.rank = 2;
    const broken = clone();
    broken.rank = 3;
    broken.payload.stays = null;
    expect(parseItineraries([second, broken, GOLDEN]).map((r) => r.rank)).toEqual([1, 2]);
  });
});
