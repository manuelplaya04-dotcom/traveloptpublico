import { memo, useId } from "react";
import { BUDGET_CURRENCIES, type BudgetCurrency, type BudgetScope } from "@/lib/contracts";

const SCOPES: { value: BudgetScope; label: string }[] = [
  { value: "total", label: "Total del viaje" },
  { value: "per_person", label: "Por persona" },
];
const input = "rounded-xl border border-line bg-white px-3 py-2.5 text-ink outline-none transition focus:border-accent focus:ring-4 focus:ring-accent-soft";

// Presupuesto opcional: monto (vacío = sin presupuesto, nunca 0), moneda y alcance. La etiqueta dice las tres cosas
// ("Presupuesto total (USD)"), así el lector de pantalla anuncia qué se está escribiendo. El motor lo pasa a dólares.
export default memo(function BudgetField({ amount, currency, scope, pax, onChange }: {
  amount: number | null; currency: BudgetCurrency; scope: BudgetScope; pax: number;
  onChange: (patch: { budget?: number | null; budgetCurrency?: BudgetCurrency; budgetScope?: BudgetScope }) => void;
}) {
  const id = useId();
  const hint = `${id}-hint`;
  const label = `Presupuesto ${scope === "total" ? "total" : "por persona"} (${currency})`;
  return (
    <fieldset className="space-y-3 sm:col-span-3" data-testid="budget-field">
      <legend className="text-sm font-medium text-ink">Presupuesto (opcional)</legend>
      <div className="grid gap-3 sm:grid-cols-[1fr_7rem]">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={id} className="text-xs font-medium text-slate-700">{label}</label>
          <input id={id} type="number" min={0} step={100} inputMode="decimal" aria-describedby={hint} className={input}
            value={amount === null || !Number.isFinite(amount) ? "" : amount}
            onChange={(e) => onChange({ budget: e.target.value === "" ? null : e.target.valueAsNumber })} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-currency`} className="text-xs font-medium text-slate-700">Moneda</label>
          <select id={`${id}-currency`} value={currency} className={input} data-testid="budget-currency"
            onChange={(e) => onChange({ budgetCurrency: e.target.value as BudgetCurrency })}>
            {BUDGET_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
      </div>
      <div role="radiogroup" aria-label="El presupuesto es" className="flex flex-wrap gap-4 text-sm">
        {SCOPES.map((s) => (
          <label key={s.value} className="flex cursor-pointer items-center gap-2">
            <input type="radio" name={`${id}-scope`} value={s.value} checked={scope === s.value}
              onChange={() => onChange({ budgetScope: s.value })} className="size-4 accent-[var(--color-accent)]" />
            {s.label}
          </label>
        ))}
      </div>
      <p id={hint} className="text-xs text-muted">
        Es una referencia: buscamos igual el viaje más barato y, si se pasa, te decimos por cuánto y qué cambio lo hace
        entrar. {scope === "per_person" && `Lo multiplicamos por ${pax} ${pax === 1 ? "viajero" : "viajeros"}. `}
        {currency === "ARS" && "Lo pasamos a dólares al dólar tarjeta del día. "}
        {(currency === "EUR" || currency === "BRL") && "Lo pasamos a dólares al cambio oficial del día. "}
        Dejalo vacío si no tenés uno.
      </p>
    </fieldset>
  );
});
