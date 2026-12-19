const UNITS_FORMAT = new Intl.NumberFormat("en-US"); // un solo formateador (se llama por cada precio en pantalla)

// Mismo formato que engine/app/domain/money.py::fmt. Opera sobre enteros: sin errores de coma flotante.
export function fmtMinor(minor: number, currency = "USD"): string {
  if (!Number.isSafeInteger(minor)) throw new Error(`monto no entero: ${minor}`);
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  const units = UNITS_FORMAT.format(Math.trunc(abs / 100));
  const cents = String(abs % 100).padStart(2, "0");
  return `${sign}${currency} ${units}.${cents}`;
}

const LOCAL_FORMAT = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 0 });

/** Monto en la moneda que cargó la persona, con enteros: USD como el resto del sitio; pesos sin centavos y euros o
 *  reales con coma decimal (como se escriben acá). */
export function fmtLocal(minor: number, currency: string): string | null {
  if (!Number.isSafeInteger(minor) || minor < 0) return null;
  if (currency === "USD") return fmtMinor(minor);
  const units = LOCAL_FORMAT.format(Math.trunc(minor / 100));
  return currency === "ARS" ? `ARS ${units}` : `${currency} ${units},${String(minor % 100).padStart(2, "0")}`;
}

export function toMinor(units: number): number {
  return Math.round(units * 100);
}

export function minorToUnits(minor: number): number {
  return minor / 100;
}
