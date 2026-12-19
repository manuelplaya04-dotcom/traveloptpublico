// Presupuesto del pedido en palabras. Funciones puras (se testean sin React).
import type { TripRequest } from "@/lib/contracts";
import { fmtLocal } from "@/lib/money";

const RATE: Record<string, string> = { ARS: "al dólar tarjeta", EUR: "al cambio oficial", BRL: "al cambio oficial" };

/** "Tu presupuesto: ARS 7.000.000 por persona (USD 18,696.58 para el viaje, al dólar tarjeta del día de la búsqueda)".
 *  null si no hay presupuesto o se cargó como total en dólares (el total ya lo dice todo). `money` formatea USD en la
 *  moneda que eligió ver la persona. */
export function budgetSummary(req: Pick<TripRequest, "budget" | "budget_minor">, money: (usdMinor: number) => string): string | null {
  const b = req.budget;
  if (!b || req.budget_minor === null || (b.currency === "USD" && b.scope === "total")) return null;
  const original = fmtLocal(b.amount_minor, b.currency);
  if (!original) return null;
  const how = b.currency === "USD" ? "" : `, ${RATE[b.currency]} del día de la búsqueda`;
  return `Tu presupuesto: ${original}${b.scope === "per_person" ? " por persona" : ""} (${money(req.budget_minor)} para el viaje${how}).`;
}
