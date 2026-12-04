// Frontera de deserialización de las ofertas de vuelo (run_offers, JSONB que escribe el motor). Se valida y normaliza
// al leerlas, una sola vez, para que ningún componente reciba un dato que lo haga lanzar:
// - lo imprescindible (id, aeropuertos, fecha-hora local, escalas, precio) inválido o ausente -> la oferta se descarta;
// - lo opcional inválido (segmentos, escalas, instantes UTC, duración, link) -> null = no informado, nunca deducido;
// - escalas que no coinciden con la cantidad informada -> no informadas (no se muestra un aeropuerto dudoso).
import { z } from "zod";
import type { ActivityOfferRow, FlightOffer, TransportQuote, WeatherDay } from "@/lib/types";

const iata = z.string().regex(/^[A-Z]{3}$/);
const localDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/); // hora local del aeropuerto, sin zona
const minor = z.number().int().min(0).max(1e10);
const optional = <T extends z.ZodType>(t: T) => t.nullish().catch(null).transform((v) => v ?? null);

const segmentSchema = z.object({
  flight_number: z.string().min(1).max(16),
  airline: optional(z.string().min(1).max(80)),
  origin: iata,
  destination: iata,
});
const layoverSchema = z.object({
  airport: optional(iata),
  name: optional(z.string().min(1).max(120)),
  duration_min: optional(z.number().int().positive()),
});

const flightOfferSchema = z.object({
  id: z.string().min(1).max(200),
  provider: z.string().min(1).max(80),
  origin: iata,
  destination: iata,
  depart_at: localDateTime,
  arrive_at: localDateTime,
  depart_utc: optional(z.string()),
  arrive_utc: optional(z.string()),
  duration_min: optional(z.number().int().positive()),
  stops: z.number().int().min(0).max(10),
  carrier: z.string().min(1).max(8),
  segments: optional(z.array(segmentSchema).min(1).max(8)),
  layovers: optional(z.array(layoverSchema).max(7)),
  price_per_pax_minor: minor,
  included_bags: minor.catch(0),
  bag_fee_minor: minor.catch(0),
  bag_fee_known: z.boolean().optional().catch(undefined),
  seats_available: minor,
  deeplink: optional(z.string().max(2000)),
  fetched_at: optional(z.string()),
}).transform((o): FlightOffer => ({ ...o, layovers: o.layovers && o.layovers.length !== o.stops ? null : o.layovers }));

/** Filas de run_offers (kind "flights") -> ofertas válidas. Lo que no se puede mostrar sin inventar, se descarta. */
export function parseFlightOffers(rows: unknown[]): FlightOffer[] {
  return rows.flatMap((r) => {
    const parsed = flightOfferSchema.safeParse(r);
    return parsed.success ? [parsed.data] : [];
  });
}

// Clima, traslados y actividades: se valida lo que la vista calcula o formatea (fechas, números finitos) y se conserva el
// resto tal cual. Un ítem que no cumple se descarta: la sección muestra lo que hay o su aviso de "sin datos".
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const finite = z.number().refine(Number.isFinite);
const cityCode = z.string().regex(/^[A-Z]{2,5}$/);
const weatherSchema = z.looseObject({
  city: cityCode, date: isoDate, tmax_c: finite, heavy_rain_prob: finite.pipe(z.number().min(0).max(1)), source: z.string(),
});
const transportSchema = z.looseObject({
  id: z.string().min(1), city: cityCode, mode: z.enum(["car_rental", "transfers"]),
  per_day_minor: minor, per_trip_minor: minor, trips: z.number().int().min(0), fixed_minor: minor, tax_bps: z.number().int().min(0),
  deeplink: z.string().nullable().catch(null),
});
const activitySchema = z.looseObject({
  id: z.string().min(1), city: cityCode, activity_key: z.string().min(1), name: z.string().min(1), date: isoDate,
  price_per_pax_minor: minor, outdoor: z.boolean(), slots: z.union([z.literal(1), z.literal(2)]),
  deeplink: z.string().nullable().catch(null),
});

const parseWith = <T>(schema: z.ZodType) => (rows: unknown[]): T[] =>
  rows.flatMap((r) => {
    const parsed = schema.safeParse(r);
    return parsed.success ? [parsed.data as T] : [];
  });
export const parseWeather = parseWith<WeatherDay>(weatherSchema);
export const parseTransport = parseWith<TransportQuote>(transportSchema);
export const parseActivities = parseWith<ActivityOfferRow>(activitySchema);
