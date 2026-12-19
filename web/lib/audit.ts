// "Mejorar mi plan actual": borradores de los ítems del plan, su conversión al contrato del motor
// (engine/app/benchmark/models.py) y la validación del reporte. Funciones puras: se testean sin React.
import { z } from "zod";
import { cityByCode, ORIGINS } from "@/lib/cities";
import { addDays, isIsoDate } from "@/lib/dates";
import type { OnboardingState } from "@/lib/onboarding";
import { parsePlanLink, publicHttpsUrl, type LinkFields, type PlanKind } from "@/lib/planLink";

export type Mode = "scratch" | "audit";
export const CURRENCIES = ["USD", "ARS", "EUR"] as const;
export type Currency = (typeof CURRENCIES)[number];
export type ItemStatus = "watching" | "booked";
export const MAX_ITEMS = 20; // tope del contrato

// Borrador de un ítem tal como lo edita la persona: todo en texto (los <input> devuelven texto). "" = no lo sabe.
export type Draft = {
  id: string;
  kind: PlanKind;
  link: string;
  price: string;
  currency: Currency;
  status: ItemStatus;
  penalty: string;
  origin: string;
  destination: string;
  date: string;
  stops: string;
  airline: string;
  city: string;
  name: string;
  check_in: string;
  check_out: string;
  lodging_type: "" | "hotel" | "rental";
  rating: string;
  kitchen: "" | "yes" | "no";
  // campos que se completaron desde el link o desde el paso 1 (se muestran marcados; la persona los puede cambiar)
  prefilled: string[];
};

const BLANK: Omit<Draft, "id" | "kind"> = {
  link: "", price: "", currency: "USD", status: "watching", penalty: "", origin: "", destination: "", date: "",
  stops: "", airline: "", city: "", name: "", check_in: "", check_out: "", lodging_type: "", rating: "", kitchen: "",
  prefilled: [],
};

/** Monto escrito por la persona -> centavos, con enteros. Acepta "1500", "1.500", "1,500.50", "1.500,50" y "99,9";
 *  el último separador seguido de 1 o 2 cifras es el decimal, seguido de 3 es de miles. null si no es un monto. */
export function parseAmount(raw: string): number | null {
  const s = raw.replace(/\s|\$|USD|ARS|EUR|€/gi, "");
  if (!/^\d[\d.,]*$/.test(s)) return null;
  const m = /^(.*?)(?:([.,])(\d{1,2}))?$/.exec(s);
  const intPart = m?.[1] ?? "";
  const dec = m?.[3] ?? "";
  if (!/^\d{1,3}([.,]\d{3})*$|^\d+$/.test(intPart)) return null;
  if (m?.[2] && intPart.includes(m[2])) return null; // "12,345,6": el mismo signo no puede ser de miles y decimal
  const units = Number(intPart.replace(/[.,]/g, ""));
  const minor = units * 100 + Number(dec.padEnd(2, "0") || 0);
  return Number.isSafeInteger(minor) && minor <= 10 ** 10 ? minor : null;
}

let seq = 0;
const newId = (kind: PlanKind) => `${kind}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

// Paso 1 -> tramos y estadías del viaje (el mismo orden que eligió la persona). Sirve para pre-llenar, nunca obliga.
type Trip = Pick<OnboardingState, "origin" | "cities" | "departDate">;

export function tripStays(t: Trip) {
  let day = t.departDate;
  return t.cities.map((c) => {
    const stay = { city: c.code, check_in: day, check_out: isIsoDate(day) ? addDays(day, c.nights) : "" };
    day = stay.check_out;
    return stay;
  });
}

export function tripLegs(t: Trip) {
  const home = ORIGINS.find((o) => o.code === t.origin)?.airports[0] ?? t.origin;
  const stays = tripStays(t);
  const airport = (code: string) => cityByCode(code)?.airports[0] ?? code;
  const stops = [home, ...stays.map((s) => airport(s.city)), home];
  const dates = [...stays.map((s) => s.check_in), stays.at(-1)?.check_out ?? ""];
  return stops.slice(0, -1).map((from, i) => ({ origin: from, destination: stops[i + 1], date: dates[i] }));
}

/** Ítem nuevo pre-llenado con el próximo tramo o estadía del paso 1 que todavía no está en el plan. */
export function newDraft(kind: PlanKind, trip: Trip, items: Draft[]): Draft {
  const base: Draft = { ...BLANK, id: newId(kind), kind };
  const used = items.filter((d) => d.kind === kind).length;
  if (kind === "flight") {
    const leg = tripLegs(trip)[used];
    return leg ? { ...base, ...leg, prefilled: ["origin", "destination", "date"] } : base;
  }
  const stay = tripStays(trip)[kind === "lodging" ? used : 0];
  if (!stay) return base;
  return kind === "lodging"
    ? { ...base, city: stay.city, check_in: stay.check_in, check_out: stay.check_out, prefilled: ["city", "check_in", "check_out"] }
    : { ...base, city: stay.city, prefilled: ["city"] };
}

/** Lo que el link trae explícitamente pisa el borrador; lo que no trae queda como estaba. */
export function withLink(d: Draft, link: string): { draft: Draft; detected: (keyof LinkFields)[]; error?: string } {
  const parsed = parsePlanLink(link);
  if (!parsed.ok) {
    const error = parsed.error === "unsafe" ? "Por seguridad solo aceptamos links https de sitios públicos."
      : parsed.error === "unsupported" ? "No reconocemos ese sitio: completá los datos a mano."
        : "Eso no parece un link.";
    return { draft: { ...d, link }, detected: [], error };
  }
  if (parsed.kind !== d.kind) {
    return { draft: { ...d, link }, detected: [], error: "Ese link es de otro tipo de ítem." };
  }
  const patch: Partial<Draft> = {};
  for (const k of parsed.detected) patch[k] = (parsed.fields[k] ?? "") as never;
  return { draft: { ...d, ...patch, link, prefilled: [...new Set([...d.prefilled, ...parsed.detected])] }, detected: parsed.detected };
}

// ---------------------------------------------------------------- contrato (espejo de app/benchmark/models.py)

const iata = z.string().regex(/^[A-Z]{3}$/);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const city = z.string().regex(/^[A-Z]{2,5}$/);
const text = z.string().trim().min(1).max(120).regex(/^[^\u0000-\u001f<>]+$/);
const minor = z.number().int().min(0).max(10 ** 10);
const link = z.string().max(2048).refine((s) => publicHttpsUrl(s) !== null, "link inseguro");
const common = {
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  price_minor: minor.nullable(),
  currency: z.enum(CURRENCIES),
  status: z.enum(["watching", "booked"]),
  penalty_minor: minor.nullable(),
  link: link.nullable(),
};
export const planItemSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...common, kind: z.literal("flight"), origin: iata.nullable(), destination: iata.nullable(),
    date: day.nullable(), stops: z.number().int().min(0).max(3).nullable(), airline: text.nullable() }),
  z.strictObject({ ...common, kind: z.literal("lodging"), city: city.nullable(), name: text.nullable(),
    check_in: day.nullable(), check_out: day.nullable(), lodging_type: z.enum(["hotel", "rental"]).nullable(),
    rating: z.number().min(0).max(10).nullable(), kitchen: z.boolean().nullable() }),
  z.strictObject({ ...common, kind: z.literal("activity"), city: city.nullable(), name: text.nullable(),
    date: day.nullable() }),
]);
export const planSchema = z.strictObject({ items: z.array(planItemSchema).min(1).max(MAX_ITEMS) });
export type PlanItem = z.infer<typeof planItemSchema>;
export type Plan = z.infer<typeof planSchema>;

const orNull = (s: string) => (s.trim() ? s.trim() : null);
const upper = (s: string) => orNull(s.toUpperCase());
const intOrNull = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : null);
const ratingOrNull = (s: string) => {
  const n = Number(s.replace(",", "."));
  return s.trim() && Number.isFinite(n) ? n : null;
};

/** Borrador -> ítem del contrato. Vacío = null (faltante explícito); el motor dice qué falta para comparar. */
export function toPlanItem(d: Draft): PlanItem {
  const common = { id: d.id, price_minor: parseAmount(d.price), currency: d.currency, status: d.status,
    penalty_minor: d.status === "booked" ? parseAmount(d.penalty) : null, link: orNull(d.link) };
  if (d.kind === "flight") {
    return { ...common, kind: "flight", origin: upper(d.origin), destination: upper(d.destination), date: orNull(d.date),
      stops: intOrNull(d.stops), airline: orNull(d.airline) };
  }
  if (d.kind === "lodging") {
    return { ...common, kind: "lodging", city: upper(d.city), name: orNull(d.name), check_in: orNull(d.check_in),
      check_out: orNull(d.check_out), lodging_type: d.lodging_type || null, rating: ratingOrNull(d.rating),
      kitchen: d.kitchen === "" ? null : d.kitchen === "yes" };
  }
  return { ...common, kind: "activity", city: upper(d.city), name: orNull(d.name), date: orNull(d.date) };
}

const FIELD_LABEL: Record<string, string> = {
  price: "el precio", penalty: "la penalidad", origin: "el origen", destination: "el destino", date: "la fecha",
  stops: "las escalas", airline: "la aerolínea", city: "la ciudad", name: "el nombre", check_in: "la entrada",
  check_out: "la salida", rating: "la puntuación", link: "el link",
};

/** Errores de la etapa 2 en palabras. Los datos que faltan no son error (el reporte los marca): solo lo mal escrito. */
export function validatePlan(items: Draft[], services: OnboardingState["services"]): string[] {
  const errors: string[] = [];
  if (items.length === 0) errors.push("Cargá al menos un ítem de tu plan.");
  if (items.length > MAX_ITEMS) errors.push(`Podés cargar hasta ${MAX_ITEMS} ítems.`);
  const off = { flight: !services.flights, lodging: !services.lodging, activity: !services.activities };
  if (items.some((d) => off[d.kind])) errors.push("Tenés ítems de un servicio que no vamos a cotizar: quitalos o activalo en el paso 1.");
  items.forEach((d, i) => {
    const bad: string[] = [];
    if (d.price.trim() && parseAmount(d.price) === null) bad.push("price");
    if (d.status === "booked" && d.penalty.trim() && parseAmount(d.penalty) === null) bad.push("penalty");
    for (const k of ["date", "check_in", "check_out"] as const) if (d[k] && !isIsoDate(d[k])) bad.push(k);
    if (d.kind === "lodging" && isIsoDate(d.check_in) && isIsoDate(d.check_out) && d.check_out <= d.check_in) bad.push("check_out");
    if (d.stops.trim() && intOrNull(d.stops) === null) bad.push("stops");
    if (d.rating.trim() && (ratingOrNull(d.rating) === null || ratingOrNull(d.rating)! > 10)) bad.push("rating");
    const parsed = planItemSchema.safeParse(toPlanItem(d));
    if (!parsed.success) bad.push(...parsed.error.issues.map((x) => String(x.path[0])));
    const fields = [...new Set(bad.map((k) => (k === "price_minor" ? "price" : k === "penalty_minor" ? "penalty" : k)))];
    if (fields.length) errors.push(`Ítem ${i + 1}: revisá ${fields.map((f) => FIELD_LABEL[f] ?? f).join(", ")}.`);
  });
  return errors;
}

export const toPlan = (items: Draft[]): Plan => planSchema.parse({ items: items.map(toPlanItem) });

// ---------------------------------------------------------------- guardado local (el plan no viaja en la búsqueda)

const KEY = "travelopt:audit:";
const MAX_SAVED = 10;

export function saveAuditPlan(runId: string, plan: Plan, storage: Storage = localStorage) {
  try {
    const current = `${KEY}${runId}`;
    storage.setItem(current, JSON.stringify({ at: Date.now(), plan }));
    // el recién guardado nunca se descarta, aunque otro tenga la misma marca de tiempo
    const age = (k: string) => (k === current ? Infinity : Number(JSON.parse(storage.getItem(k) ?? "{}").at) || 0);
    const byAge = Object.keys(storage).filter((k) => k.startsWith(KEY)).map((k) => ({ k, at: age(k) }))
      .sort((x, y) => y.at - x.at);
    for (const { k } of byAge.slice(MAX_SAVED)) storage.removeItem(k);
  } catch {
    // almacenamiento lleno o bloqueado (modo privado): la auditoría de esta corrida no se podrá reabrir, nada más
  }
}

export function loadAuditPlan(runId: string, storage: Storage = localStorage): Plan | null {
  try {
    const raw = JSON.parse(storage.getItem(`${KEY}${runId}`) ?? "null");
    const parsed = planSchema.safeParse(raw?.plan);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- reporte del motor (frontera de datos)

const option = z.object({
  offer_id: z.string(), provider: z.string(), label: z.string(), cost_minor: z.number().int(),
  deeplink: z.string().nullable().optional(), date: z.string().nullable().optional(),
  stops: z.number().int().nullable().optional(), rating: z.number().nullable().optional(),
  kitchen: z.boolean().nullable().optional(),
});
export const VERDICTS = ["keep", "cheaper", "better", "no_comparison"] as const;
const itemReport = z.object({
  id: z.string(), kind: z.enum(["flight", "lodging", "activity"]), label: z.string(), verdict: z.enum(VERDICTS),
  reason: z.string().nullable().optional(), missing: z.array(z.string()).default([]),
  status: z.enum(["watching", "booked"]), baseline_minor: z.number().int().nullable().optional(),
  original_minor: z.number().int().nullable().optional(), currency: z.enum(CURRENCIES),
  cheapest: option.nullable().optional(), better: option.nullable().optional(),
  improvement: z.string().nullable().optional(), saving_minor: z.number().int().nullable().optional(),
  penalty_usd_minor: z.number().int().nullable().optional(), net_saving_minor: z.number().int().nullable().optional(),
  tradeoffs: z.array(z.string()).default([]),
  alerts: z.array(z.object({ code: z.string(), text: z.string() })).default([]),
});
export const reportSchema = z.object({
  items: z.array(itemReport),
  totals: z.object({ plan_minor: z.number().int(), priced_items: z.number().int(), unpriced_items: z.number().int(),
    potential_saving_minor: z.number().int() }),
  fx: z.object({ ars_cents_per_usd: z.number().int().nullable().optional(),
    eur_usd_ppm: z.number().int().nullable().optional(), stale: z.boolean().optional() }).nullable().optional(),
  explanation: z.object({ text: z.string(), source: z.enum(["ai", "rules"]) }),
});
export type AuditReport = z.infer<typeof reportSchema>;
export type ItemAudit = AuditReport["items"][number];

export function parseReport(raw: unknown): AuditReport | null {
  const r = reportSchema.safeParse(raw);
  return r.success ? r.data : null;
}

export const VERDICT_LABEL: Record<ItemAudit["verdict"], string> = {
  keep: "Mantener", cheaper: "Más barata", better: "Mejor alternativa", no_comparison: "Sin comparación",
};

export const REASON_TEXT: Record<string, string> = {
  missing_fields: "Faltan datos para comparar",
  missing_price: "Cargá el precio para saber si conviene cambiar",
  fx_unavailable: "No pudimos convertir esa moneda ahora: probá de nuevo más tarde",
  module_not_quoted: "No cotizamos ese servicio en esta búsqueda",
  not_in_trip: "No es parte de este viaje",
  no_offers: "La búsqueda no trajo opciones comparables para esas fechas",
  below_threshold: "La diferencia es menor al mínimo que vale la pena (USD 10 o 2 %)",
  plan_is_cheapest: "Tu precio es el más bajo que encontramos",
  penalty_exceeds_saving: "La penalidad por cancelar se come el ahorro",
};

export const MISSING_LABEL: Record<string, string> = {
  price_minor: "precio", origin: "origen", destination: "destino", date: "fecha", city: "ciudad", name: "nombre",
  check_in: "entrada", check_out: "salida",
};

/** Precio en su moneda original, solo con enteros (ARS 1.234.567 · EUR 1.234,56). null para USD: ya se muestra. */
const GROUPED = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 0 });
export function fmtOriginal(minorValue: number, currency: Currency): string | null {
  if (currency === "USD" || !Number.isSafeInteger(minorValue)) return null;
  const units = GROUPED.format(Math.trunc(minorValue / 100));
  return currency === "ARS" ? `ARS ${units}` : `EUR ${units},${String(minorValue % 100).padStart(2, "0")}`;
}
