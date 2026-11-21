// Frontera de deserialización de las ofertas de vuelo (run_offers, JSONB que escribe el motor). Se valida y normaliza
// al leerlas, una sola vez, para que ningún componente reciba un dato que lo haga lanzar:
// - lo imprescindible (id, aeropuertos, fecha-hora local, escalas, precio) inválido o ausente -> la oferta se descarta;
// - lo opcional inválido (segmentos, escalas, instantes UTC, duración, link) -> null = no informado, nunca deducido;
// - escalas que no coinciden con la cantidad informada -> no informadas (no se muestra un aeropuerto dudoso).
import { z } from "zod";
import type { FlightOffer } from "@/lib/types";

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
