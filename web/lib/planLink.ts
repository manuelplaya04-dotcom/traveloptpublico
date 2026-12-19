// Lectura de links de reserva para pre-llenar el plan ("Mejorar mi plan actual"). Determinística y local: se analiza
// solo el texto de la URL (ruta y parámetros), sin ningún fetch, así que no hay superficie de SSRF ni datos que salgan
// del navegador. Lo que el link no trae queda en null y se lista en `missing` para completarlo a mano: nunca se inventa
// un precio, un horario ni un hotel.

export type PlanKind = "flight" | "lodging" | "activity";

export type LinkFields = {
  origin: string | null;
  destination: string | null;
  date: string | null;
  check_in: string | null;
  check_out: string | null;
  name: string | null;
  lodging_type: "hotel" | "rental" | null;
};

export type ParsedLink =
  | { ok: true; kind: PlanKind; site: string; fields: LinkFields; detected: (keyof LinkFields)[]; missing: string[] }
  | { ok: false; error: "invalid" | "unsafe" | "unsupported" };

export const MAX_LINK = 2048; // mismo tope que el motor (app/benchmark/models.py)
const RESERVED_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home", ".test", ".example", ".invalid", ".onion"];
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const IATA = /^[A-Z]{3}$/;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Mismo criterio que `_public_https` del motor: https, host público con nombre, sin credenciales ni IP literal. */
export function publicHttpsUrl(raw: string): URL | null {
  const text = raw.trim();
  if (!text || text.length > MAX_LINK || /[\u0000-\u0020]/.test(text)) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (url.protocol !== "https:" || url.username || url.password || !host.includes(".")) return null;
  if (IPV4.test(host) || host.startsWith("[")) return null; // IPv4 o IPv6 literal (red local, metadatos de la nube)
  if (host === "localhost" || RESERVED_SUFFIXES.some((s) => host.endsWith(s))) return null;
  return url;
}

const EMPTY: LinkFields = { origin: null, destination: null, date: null, check_in: null, check_out: null, name: null,
  lodging_type: null };

const isDate = (s: string | null | undefined): s is string => !!s && ISO.test(s) &&
  new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const iso = (s: string | null | undefined) => (isDate(s) ? s : null);
const code = (s: string | null | undefined) => (s && IATA.test(s.toUpperCase()) ? s.toUpperCase() : null);

/** "the-plaza-hotel" -> "The Plaza Hotel": el nombre está en la URL, solo se le cambia el formato. */
function fromSlug(slug: string | undefined): string | null {
  const words = (slug ?? "").replace(/\.[a-z]+$/i, "").split(/[-_+\s]+/).filter(Boolean);
  const name = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(" ").trim();
  return name && name.length <= 120 && !/[<>%]/.test(name) ? name : null;
}

/** Segmento de ruta decodificado; uno con un escape roto (%E0%A4%A) queda tal cual en vez de romper la lectura. */
function segment(p: string): string {
  try {
    return decodeURIComponent(p);
  } catch {
    return p;
  }
}

/** Skyscanner usa "AAMMDD" en la ruta. */
const yymmdd = (s: string | undefined) => (s && /^\d{6}$/.test(s) ? iso(`20${s.slice(0, 2)}-${s.slice(2, 4)}-${s.slice(4, 6)}`) : null);

type Reader = (url: URL, path: string[]) => { kind: PlanKind; fields: Partial<LinkFields> } | null;

const q = (url: URL, ...names: string[]) => names.map((n) => url.searchParams.get(n)).find((v) => v) ?? null;

// Un lector por sitio. Cada uno devuelve solo lo que el link dice de forma explícita.
const READERS: { site: string; hosts: string[]; read: Reader }[] = [
  { site: "Google Flights", hosts: ["google."], read: (url, path) => {
    if (path[0] !== "travel" || path[1] !== "flights") return null;
    const m = /from\s+([A-Z]{3})\s+to\s+([A-Z]{3})(?:\s+on\s+(\d{4}-\d{2}-\d{2}))?/i.exec(url.searchParams.get("q") ?? "");
    return { kind: "flight", fields: { origin: code(m?.[1]), destination: code(m?.[2]), date: iso(m?.[3]) } };
  } },
  { site: "Skyscanner", hosts: ["skyscanner."], read: (_url, path) => {
    const i = path.findIndex((p) => p === "vuelos" || p === "flights");
    if (i < 0) return null;
    return { kind: "flight", fields: { origin: code(path[i + 1]), destination: code(path[i + 2]), date: yymmdd(path[i + 3]) } };
  } },
  { site: "Kayak", hosts: ["kayak."], read: (_url, path) => {
    const i = path.findIndex((p) => p === "flights" || p === "vuelos");
    const m = /^([A-Z]{3})(?:,[A-Z]{3})*-([A-Z]{3})/i.exec(path[i + 1] ?? "");
    if (i < 0 || !m) return null;
    return { kind: "flight", fields: { origin: code(m[1]), destination: code(m[2]), date: iso(path[i + 2]) } };
  } },
  { site: "Despegar", hosts: ["despegar."], read: (url, path) => {
    const i = path.indexOf("results");
    if (path.includes("flights") && i >= 0) {
      return { kind: "flight", fields: { origin: code(path[i + 2]), destination: code(path[i + 3]), date: iso(path[i + 4]) } };
    }
    if (path.includes("hoteles") || path.includes("hotels")) {
      return { kind: "lodging", fields: { check_in: iso(q(url, "checkin", "checkIn")), check_out: iso(q(url, "checkout", "checkOut")) } };
    }
    return null;
  } },
  { site: "Booking", hosts: ["booking.com"], read: (url, path) => {
    const hotel = path[0] === "hotel" ? fromSlug(path.at(-1)) : null;
    return { kind: "lodging", fields: { name: hotel, check_in: iso(q(url, "checkin")), check_out: iso(q(url, "checkout")) } };
  } },
  { site: "Airbnb", hosts: ["airbnb."], read: (url) => ({ kind: "lodging", fields: { lodging_type: "rental",
    check_in: iso(q(url, "check_in", "checkin")), check_out: iso(q(url, "check_out", "checkout")) } }) },
  { site: "Vrbo", hosts: ["vrbo.com"], read: (url) => ({ kind: "lodging", fields: { lodging_type: "rental",
    check_in: iso(q(url, "startDate", "arrival")), check_out: iso(q(url, "endDate", "departure")) } }) },
  { site: "Expedia", hosts: ["expedia."], read: (url) => ({ kind: "lodging", fields: {
    check_in: iso(q(url, "chkin", "startDate")), check_out: iso(q(url, "chkout", "endDate")) } }) },
  { site: "GetYourGuide", hosts: ["getyourguide."], read: (url, path) => {
    const slug = path.find((p) => /-t\d+$/.test(p));
    return { kind: "activity", fields: { name: fromSlug(slug?.replace(/-t\d+$/, "")), date: iso(q(url, "date_from", "date")) } };
  } },
  { site: "Viator", hosts: ["viator."], read: (_url, path) => {
    const i = path.indexOf("tours");
    return i < 0 ? null : { kind: "activity", fields: { name: fromSlug(path[i + 2]) } };
  } },
];

// Qué hace falta para comparar cada tipo de ítem (además del precio, que nunca viene en el link).
export const REQUIRED: Record<PlanKind, (keyof LinkFields | "price")[]> = {
  flight: ["origin", "destination", "date", "price"],
  lodging: ["check_in", "check_out", "price"],
  activity: ["name", "price"],
};

/** "google." vale para google.com, google.com.ar o www.google.es; "booking.com", para ese dominio y sus subdominios. */
function sameSite(host: string, h: string): boolean {
  return h.endsWith(".") ? host.startsWith(h) || host.includes(`.${h}`) : host === h || host.endsWith(`.${h}`);
}

export function parsePlanLink(raw: string): ParsedLink {
  if (!raw.trim()) return { ok: false, error: "invalid" };
  const url = publicHttpsUrl(raw);
  if (!url) {
    // una URL bien formada pero insegura (http, IP, red local) se distingue de un texto que no es URL
    return URL.canParse(raw.trim()) ? { ok: false, error: "unsafe" } : { ok: false, error: "invalid" };
  }
  const host = url.hostname.toLowerCase();
  for (const r of READERS) {
    if (!r.hosts.some((h) => sameSite(host, h))) continue;
    const out = r.read(url, url.pathname.split("/").filter(Boolean).map(segment));
    if (!out) continue;
    const fields: LinkFields = { ...EMPTY, ...out.fields };
    const detected = (Object.keys(fields) as (keyof LinkFields)[]).filter((k) => fields[k] !== null);
    const missing = REQUIRED[out.kind].filter((k) => k === "price" || fields[k as keyof LinkFields] === null);
    return { ok: true, kind: out.kind, site: r.site, fields, detected, missing };
  }
  return { ok: false, error: "unsupported" };
}
