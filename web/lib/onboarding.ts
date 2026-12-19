// Estado del onboarding → TripRequest (contrato del motor). Funciones puras: se testean sin React.
import { cityByCode, MAX_CITIES, mustDoFor, ORIGINS, sameArea } from "@/lib/cities";
import {
  ALL_SERVICES, BUDGET_CURRENCIES, BUDGET_SCOPES, constraintsSchema, NO_SERVICE_SELECTED, tripRequestSchema, type BudgetCurrency, type BudgetScope,
  type Constraints, type Services, type TripRequest,
} from "@/lib/contracts";
import { addDays, diffDays, earliestDepart, isIsoDate, MAX_DAYS_AHEAD, MIN_LEAD_DAYS, todayIso } from "@/lib/dates";
import { fmtDay } from "@/lib/format";
import demoCase from "@/lib/demo-case.json";
import { z } from "zod";
import { minorToUnits, toMinor } from "@/lib/money";

const DEMO: TripRequest = tripRequestSchema.parse(demoCase);

// Topes del contrato (CityPlan y TripRequest en el motor).
export const NIGHTS_PER_CITY = { min: 1, max: 21 } as const;
export const TRIP_NIGHTS = { min: 1, max: 60 } as const;
export const PAX = { min: 1, max: 9 } as const;

// Noches asignadas a cada ciudad: la suma tiene que coincidir con la duración del viaje.
export type CityStop = { code: string; nights: number };

// Fechas: se guardan la ida y la duración; la vuelta se DERIVA (ida + noches), así nunca puede quedar incongruente.
export type OnboardingState = {
  services: Services; // qué cotizamos: lo que la persona ya tiene resuelto no se busca ni se suma
  origin: string;
  cities: CityStop[]; // en orden de visita (si `optimizeOrder`, es solo el orden en que se eligieron)
  optimizeOrder: boolean; // el motor prueba todos los órdenes y elige el más barato (`fixed_order: false`)
  departDate: string; // primera noche del viaje (el vuelo puede salir la noche anterior)
  flexDays: number; // la ida puede correrse hasta N días más tarde (el motor prueba cada día)
  totalNights: number;
  pax: number;
  budget: number | null; // en unidades de `budgetCurrency`; null = sin presupuesto (el campo es opcional)
  budgetCurrency: BudgetCurrency;
  budgetScope: BudgetScope; // "total" del viaje o "por persona"
  constraints: Constraints;
};

// Reparto del óptimo golden (expected.json: "ORL-NYC|2027-07-08|8-4"). Con las noches fijas el motor llega al mismo
// óptimo que con los rangos del caso (USD 20,083.62), así que "Cargar caso de ejemplo" sigue reproduciendo el golden.
const GOLDEN_NIGHTS: Record<string, number> = { ORL: 8, NYC: 4 };

// Caso de ejemplo (golden): se carga a pedido desde el formulario y lo usan los tests de punta a punta.
export const GOLDEN: OnboardingState = {
  services: ALL_SERVICES,
  origin: DEMO.origin_airports[0],
  cities: DEMO.cities.map((c) => ({ code: c.code, nights: GOLDEN_NIGHTS[c.code] ?? c.min_nights })),
  optimizeOrder: !DEMO.fixed_order,
  departDate: DEMO.first_checkin_from,
  flexDays: diffDays(DEMO.first_checkin_from, DEMO.first_checkin_to),
  totalNights: DEMO.total_nights_min,
  pax: DEMO.pax,
  budget: DEMO.budget_minor === null ? null : minorToUnits(DEMO.budget_minor),
  budgetCurrency: "USD",
  budgetScope: "total",
  constraints: DEMO.constraints,
};

// Un viaje nuevo no trae franja horaria de vuelos: el formulario no la pide, así que no puede filtrar en silencio.
// (Antes heredaba 6:00 y 23:00 del caso de ejemplo y descartaba vuelos de madrugada "por tu hora mínima".)
export const DEFAULT_CONSTRAINTS: Constraints = { ...DEMO.constraints, earliest_departure_hour: null, latest_arrival_hour: null };

/** Estado de un viaje nuevo: sin destinos y con la primera noche más cercana que se puede pedir (desde la fecha de la
 * persona, nunca una fija). */
export function initialState(today = todayIso(), prefs: Pick<OnboardingState, "budgetCurrency" | "budgetScope"> =
  { budgetCurrency: "USD", budgetScope: "total" }): OnboardingState {
  return { services: ALL_SERVICES, origin: DEMO.origin_airports[0], cities: [], optimizeOrder: false,
    departDate: earliestDepart(today), flexDays: 0,
    totalNights: 7, pax: 2, budget: 5000, ...prefs, constraints: DEFAULT_CONSTRAINTS };
}

export type StepErrors = { destinations: string[]; dates: string[]; preferences: string[] };

// Un <input type="number"> vacío o con texto llega como NaN: se rechaza acá en vez de romper al construir el pedido.
const intIn = (v: number, r: { min: number; max: number }) => Number.isInteger(v) && v >= r.min && v <= r.max;

export const assignedNights = (cities: CityStop[]) => cities.reduce((a, c) => a + c.nights, 0);

export const FLEX_DAYS = { min: 0, max: 3 } as const;

/** Toggle de destino: si está, se quita; si no, se agrega al final (hasta MAX_CITIES). Si el reparto venía cuadrado
 *  (o no había destinos), la duración acompaña el cambio para que la suma siga coincidiendo. */
export function toggleCity(s: OnboardingState, code: string): Partial<OnboardingState> {
  const chosen = s.cities.some((c) => c.code === code);
  const info = cityByCode(code);
  if (!chosen && (!info || s.cities.length >= MAX_CITIES)) return {};
  return withCities(s, chosen ? s.cities.filter((c) => c.code !== code) : [...s.cities, { code, nights: info!.defaultNights }]);
}

/** Cambia los destinos o sus noches; si el reparto venía cuadrado (o no había destinos), la duración acompaña. */
export function withCities(s: OnboardingState, cities: CityStop[]): Partial<OnboardingState> {
  const synced = s.cities.length === 0 || assignedNights(s.cities) === s.totalNights;
  const total = assignedNights(cities);
  return synced && intIn(total, TRIP_NIGHTS) ? { cities, totalNights: total } : { cities };
}

/** Fecha de vuelta: ida + noches. Indefinida mientras alguno de los dos datos no sea válido. */
export function returnDate(s: Pick<OnboardingState, "departDate" | "totalNights">): string | undefined {
  return isIsoDate(s.departDate) && intIn(s.totalNights, TRIP_NIGHTS) ? addDays(s.departDate, s.totalNights) : undefined;
}

/** Límites del selector de vuelta: entre 1 y 60 noches después de la ida. */
export function returnBounds(departDate: string) {
  return isIsoDate(departDate)
    ? { min: addDays(departDate, TRIP_NIGHTS.min), max: addDays(departDate, TRIP_NIGHTS.max) }
    : undefined;
}

/** Elegir la vuelta recalcula la duración y ajusta la última ciudad para que el reparto siga sumando. */
export function withReturnDate(s: OnboardingState, iso: string): Partial<OnboardingState> {
  if (!isIsoDate(iso) || !isIsoDate(s.departDate)) return {};
  const totalNights = diffDays(s.departDate, iso);
  if (!intIn(totalNights, TRIP_NIGHTS)) return {};
  const delta = totalNights - s.totalNights;
  const last = s.cities.at(-1);
  if (!last || !intIn(last.nights + delta, NIGHTS_PER_CITY) || assignedNights(s.cities) !== s.totalNights) {
    return { totalNights };
  }
  return { totalNights, cities: [...s.cities.slice(0, -1), { ...last, nights: last.nights + delta }] };
}

export function validate(s: OnboardingState, today = todayIso()): StepErrors {
  const e: StepErrors = { destinations: [], dates: [], preferences: [] };
  const name = (code: string) => cityByCode(code)?.name ?? code;

  if (!(s.services.flights || s.services.lodging || s.services.activities)) e.destinations.push(NO_SERVICE_SELECTED);
  if (s.cities.length === 0) e.destinations.push("Elegí al menos un destino.");
  if (s.cities.length > MAX_CITIES) e.destinations.push(`Podés elegir hasta ${MAX_CITIES} destinos.`);
  for (const c of s.cities) {
    if (!cityByCode(c.code)) e.destinations.push(`Destino desconocido: ${c.code}.`);
    else if (!intIn(c.nights, NIGHTS_PER_CITY)) {
      e.destinations.push(`${name(c.code)}: entre ${NIGHTS_PER_CITY.min} y ${NIGHTS_PER_CITY.max} noches.`);
    }
  }
  const infos = s.cities.map((c) => cityByCode(c.code)).filter((c) => c !== undefined);
  for (const [i, a] of infos.entries()) {
    const b = infos.slice(i + 1).find((x) => sameArea(a, x));
    if (b) e.destinations.push(`${b.name} y ${a.name} comparten aeropuertos: elegí una sola (no hay vuelo entre ambas).`);
  }
  if (!intIn(s.totalNights, TRIP_NIGHTS)) {
    e.destinations.push(`La duración del viaje tiene que ser de ${TRIP_NIGHTS.min} a ${TRIP_NIGHTS.max} noches.`);
  } else if (s.cities.length && e.destinations.length === 0) {
    const diff = s.totalNights - assignedNights(s.cities);
    if (diff !== 0) {
      e.destinations.push(`Asignaste ${assignedNights(s.cities)} noches y el viaje dura ${s.totalNights}: ` +
        (diff > 0 ? `te falta repartir ${diff}.` : `sobran ${-diff}.`));
    }
  }

  if (!isIsoDate(s.departDate)) e.dates.push("Elegí una fecha de ida válida.");
  else if (s.departDate < today) e.dates.push("La fecha de ida no puede estar en el pasado.");
  else if (s.departDate < earliestDepart(today)) e.dates.push(tooSoon(today));
  else if (s.departDate > addDays(today, MAX_DAYS_AHEAD)) e.dates.push("Podés planificar hasta 2 años adelante.");
  if (!intIn(s.flexDays, FLEX_DAYS)) e.dates.push(`La flexibilidad va de ${FLEX_DAYS.min} a ${FLEX_DAYS.max} días.`);
  if (!intIn(s.pax, PAX)) e.dates.push(`Entre ${PAX.min} y ${PAX.max} viajeros.`);
  // Vacío (null) vale: es opcional. Un monto escrito tiene que ser positivo.
  if (s.budget !== null && (!Number.isFinite(s.budget) || s.budget <= 0)) e.dates.push("Indicá un presupuesto mayor a cero.");

  // Preferencias: los topes salen del contrato (constraintsSchema), no se repiten acá.
  const prefs = constraintsSchema.safeParse(s.constraints);
  if (!prefs.success) {
    const fields = new Set(prefs.error.issues.map((i) => String(i.path[0])));
    for (const f of fields) e.preferences.push(`${PREFERENCE_LABEL[f] ?? f}: valor fuera de rango.`);
  }
  return e;
}

const PREFERENCE_LABEL: Record<string, string> = {
  min_bathrooms: "Baños mínimos",
  max_stops: "Escalas máximas",
  checked_bags_per_pax: "Valijas despachadas por persona",
  max_heavy_rain_prob: "Lluvia máxima (0 a 1)",
};

export const hasErrors = (e: StepErrors) => Object.values(e).some((list) => list.length > 0);

export function buildTripRequest(s: OnboardingState): TripRequest {
  return tripRequestSchema.parse({
    case_key: null, // el motor reconoce solo su caso de prueba (ruta, fechas y noches): la web no conoce datos de prueba
    // sin vuelos no hay desde dónde salir; "Ezeiza o Aeroparque" manda los dos aeropuertos
    origin_airports: s.services.flights ? [...(ORIGINS.find((o) => o.code === s.origin)?.airports ?? [s.origin])] : [],
    services: s.services,
    cities: s.cities.map((c) => {
      const info = cityByCode(c.code);
      if (!info) throw new Error(`Destino desconocido: ${c.code}`);
      return { code: info.code, name: info.name, airports: info.airports, lat: info.lat, lon: info.lon,
        min_nights: c.nights, max_nights: c.nights, must_do: s.services.activities ? mustDoFor(info, c.nights) : [] };
    }),
    fixed_order: !(s.optimizeOrder && s.cities.length > 1), // con una sola ciudad no hay orden que elegir
    first_checkin_from: s.departDate,
    first_checkin_to: addDays(s.departDate, s.flexDays),
    total_nights_min: s.totalNights,
    total_nights_max: s.totalNights,
    pax: s.pax,
    ...budgetFields(s),
    currency: DEMO.currency,
    constraints: s.constraints,
    top_n: DEMO.top_n,
  });
}

/** Presupuesto del pedido. En "USD total" solo `budget_minor`: el pedido queda idéntico al de siempre (caso golden, cachés).
 *  En otra moneda o por persona se manda también como lo cargó la persona (`budget`) y el motor lo fija en USD del
 *  total al crear la corrida; `budget_minor` va solo si ya está en dólares. */
export function budgetFields(s: Pick<OnboardingState, "budget" | "budgetCurrency" | "budgetScope" | "pax">):
  Pick<TripRequest, "budget_minor" | "budget"> {
  if (s.budget === null) return { budget_minor: null };
  const amount = toMinor(s.budget);
  if (s.budgetCurrency === "USD" && s.budgetScope === "total") return { budget_minor: amount };
  const usdTotal = s.budgetScope === "per_person" ? amount * s.pax : amount;
  return {
    budget_minor: s.budgetCurrency === "USD" ? usdTotal : null,
    budget: { amount_minor: amount, currency: s.budgetCurrency, scope: s.budgetScope },
  };
}

// ---------------------------------------------------------------- filtros de "A medida"

export type ActiveFilter = { key: keyof Constraints; label: string };

const hourLabel = (h: number) => `${h}:00`;

/** Condiciones que difieren de las de un viaje nuevo, solo de los módulos que se cotizan. En "Armado rápido" no se
 *  muestran los controles, así que estas se listan con un botón para limpiarlas: nunca se aplican en silencio.
 *  null y false son "sin pedir" (no un filtro); solo `true` exige cocina. */
export function activeFilters(c: Constraints, services: Services, base: Constraints = DEFAULT_CONSTRAINTS): ActiveFilter[] {
  const out: ActiveFilter[] = [];
  if (services.flights) {
    if (c.max_stops !== base.max_stops) {
      out.push({ key: "max_stops", label: c.max_stops === 0 ? "Solo vuelos directos" : `Hasta ${c.max_stops} escalas por tramo` });
    }
    if (c.earliest_departure_hour != null) out.push({ key: "earliest_departure_hour", label: `Salir desde las ${hourLabel(c.earliest_departure_hour)}` });
    if (c.latest_arrival_hour != null) out.push({ key: "latest_arrival_hour", label: `Llegar hasta las ${hourLabel(c.latest_arrival_hour)}` });
    if (c.checked_bags_per_pax !== base.checked_bags_per_pax) {
      out.push({ key: "checked_bags_per_pax", label: `${c.checked_bags_per_pax} valijas despachadas por persona` });
    }
  }
  if (services.lodging) {
    if (c.min_bathrooms !== base.min_bathrooms) out.push({ key: "min_bathrooms", label: `Al menos ${c.min_bathrooms} baños` });
    if (c.require_kitchen === true) out.push({ key: "require_kitchen", label: "Alojamiento con cocina" });
  }
  if (services.activities && c.max_heavy_rain_prob !== base.max_heavy_rain_prob) {
    out.push({ key: "max_heavy_rain_prob", label: `Lluvia máxima ${Math.round(c.max_heavy_rain_prob * 100)}%` });
  }
  return out;
}

/** Lo que busca "Armado rápido" sin filtros propios: las condiciones de un viaje nuevo, dichas en palabras. */
export function standardConditions(services: Services, c: Constraints = DEFAULT_CONSTRAINTS): string[] {
  const out: string[] = [];
  if (services.flights) {
    out.push(c.max_stops === 0 ? "solo vuelos directos" : `hasta ${c.max_stops} escala${c.max_stops === 1 ? "" : "s"} por tramo`);
    out.push(`${c.checked_bags_per_pax} valija despachada por persona`);
  }
  if (services.lodging) out.push(`al menos ${c.min_bathrooms} baño${c.min_bathrooms === 1 ? "" : "s"} para el grupo`);
  return out;
}

// ---------------------------------------------------------------- preferencias del formulario

export type TripMode = "quick" | "custom";
export const FORM_PREFS_KEY = "travelopt:onboarding:v1";
export type FormPrefs = { mode: TripMode; budgetCurrency: BudgetCurrency; budgetScope: BudgetScope };

// Cada campo con su valor por omisión: un guardado viejo, parcial o roto nunca rompe el formulario. "A medida" es el
// flujo de siempre (decisión 28 de project_guidelines.md).
const formPrefsSchema = z.object({
  mode: z.enum(["quick", "custom"]).catch("custom"),
  budgetCurrency: z.enum(BUDGET_CURRENCIES).catch("USD"),
  budgetScope: z.enum(BUDGET_SCOPES).catch("total"),
});
const DEFAULT_PREFS: FormPrefs = { mode: "custom", budgetCurrency: "USD", budgetScope: "total" };

export function loadFormPrefs(storage: Pick<Storage, "getItem"> | null): FormPrefs {
  try {
    const parsed = formPrefsSchema.safeParse(JSON.parse(storage?.getItem(FORM_PREFS_KEY) ?? "{}"));
    return parsed.success ? parsed.data : DEFAULT_PREFS;
  } catch {
    return DEFAULT_PREFS; // JSON roto o almacenamiento bloqueado (modo privado)
  }
}

export function saveFormPrefs(storage: Pick<Storage, "setItem"> | null, prefs: FormPrefs): void {
  try {
    storage?.setItem(FORM_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // almacenamiento lleno o bloqueado: la próxima vez se abre con los valores por omisión
  }
}

/** Días de actividades que pide una selección (día completo = 1, medio día = ½) contra los días disponibles. */
export function activityLoad(chosen: { slots: number }[], availableDays: number) {
  const days = chosen.reduce((a, c) => a + c.slots, 0) / 2;
  return { days, availableDays, fits: days <= availableDays };
}

/** Por qué no se puede salir antes: se muestra junto al calendario y como error si la fecha quedó vieja. */
export const tooSoon = (today: string) =>
  `La primera noche puede ser desde el ${fmtDay(earliestDepart(today))}: con menos de ${MIN_LEAD_DAYS * 24} h casi no ` +
  "quedan vuelos ni lugar, y la búsqueda fallaría.";
