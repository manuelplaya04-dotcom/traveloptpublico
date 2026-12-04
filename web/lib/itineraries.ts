// Frontera de deserialización de los itinerarios (tabla itineraries, JSONB que escribe el motor). Valida lo que usa la
// vista (estadías, vuelos elegidos, desglose, fechas) y conserva el resto tal cual (looseObject): un itinerario
// incompleto o corrupto se descarta en vez de llegar a un componente que lanzaría y mostraría el Error Boundary.
// Coherencia de totales: el total de la fila tiene que ser el del itinerario y el del desglose (conciliación al centavo);
// si no coinciden, el dato está corrupto y no se muestra.
import { z } from "zod";
import type { ItineraryRow } from "@/lib/types";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const localDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
const int = z.number().int();
const minor = int.min(0);
const cityCode = z.string().regex(/^[A-Z]{2,5}$/);
const iata = z.string().regex(/^[A-Z]{3}$/);

const lodging = z.looseObject({
  offer_id: z.string().min(1), name: z.string(), cost_minor: minor, deeplink: z.string().nullable(),
  units: z.array(z.looseObject({ qty: int.min(1), capacity: int.min(1), bathrooms: int.min(0) })),
});
const stay = z.looseObject({
  city: cityCode, check_in: isoDate, check_out: isoDate, nights: int.min(1),
  lodging: lodging.nullable(),
  activities: z.array(z.looseObject({ date: isoDate, name: z.string(), cost_minor: minor, outdoor: z.boolean() })),
  transport_cost_minor: minor,
  lodging_options: z.array(z.looseObject({ offer_id: z.string().min(1), name: z.string() })).optional(),
}).refine((s) => s.check_in < s.check_out, "estadía con fechas invertidas");
const chosenFlight = z.looseObject({
  leg: int.min(0), cost_minor: minor,
  offer: z.looseObject({ id: z.string().min(1), origin: iata, destination: iata, depart_at: localDateTime,
    arrive_at: localDateTime, carrier: z.string().min(1), stops: int.min(0) }),
});
const payload = z.looseObject({
  order: z.array(cityCode).min(1),
  first_checkin: isoDate,
  nights: z.record(z.string(), int.min(1)),
  total_minor: minor,
  stays: z.array(stay).min(1),
  flights: z.array(chosenFlight),
  breakdown: z.looseObject({
    total_minor: minor, per_pax_minor: z.array(int), by_category: z.record(z.string(), int), lines: z.array(z.looseObject({})),
  }),
});
const row = z.object({ rank: int.min(1), total_minor: minor, within_budget: z.boolean(), payload })
  .refine((r) => r.total_minor === r.payload.total_minor && r.total_minor === r.payload.breakdown.total_minor,
    "totales que no concilian")
  .refine((r) => r.payload.order.every((c) => r.payload.stays.some((s) => s.city === c)), "orden sin estadía");

/** Filas de `itineraries` -> las que se pueden mostrar sin inventar ni lanzar, en orden de rank. */
export function parseItineraries(rows: unknown): ItineraryRow[] {
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((r) => {
    const parsed = row.safeParse(r);
    // Validado contra el contrato de la vista: el resto de los campos se conserva tal cual (looseObject).
    return parsed.success ? [parsed.data as unknown as ItineraryRow] : [];
  }).sort((a, b) => a.rank - b.rank);
}
