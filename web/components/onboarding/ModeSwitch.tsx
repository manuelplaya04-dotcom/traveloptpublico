import { ClipboardCheck, SlidersHorizontal, Zap, type LucideIcon } from "lucide-react";
import { memo } from "react";
import type { Mode } from "@/lib/audit";

const MODES: { value: Mode; label: string; hint: string; Icon: LucideIcon }[] = [
  { value: "quick", label: "Armado rápido", hint: "Elegí ciudades, presupuesto aproximado y fechas; el motor arma el viaje.", Icon: Zap },
  { value: "custom", label: "A medida", hint: "Activá filtros y personalización fina (escalas, horarios, alojamientos y reglas).", Icon: SlidersHorizontal },
  { value: "audit", label: "Mejorar mi plan actual", hint: "Cargás lo que ya tenés y lo comparamos ítem por ítem.", Icon: ClipboardCheck },
];

// Selector de modo: radios nativos (flechas para moverse, Espacio para elegir; el lector de pantalla anuncia el grupo y
// la opción). El aspecto de tarjeta lo da el <label>; el foco visible queda en la tarjeta entera. Cambiar de modo no
// toca los datos del viaje: destinos, viajeros, fechas y presupuesto se conservan.
export default memo(function ModeSwitch({ value, onChange }: { value: Mode; onChange: (m: Mode) => void }) {
  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium text-ink">¿Cómo querés armarlo?</legend>
      <div className="grid gap-2 sm:grid-cols-3">
        {MODES.map(({ value: m, label, hint, Icon }) => {
          const on = value === m;
          return (
            <label key={m} data-testid={`mode-${m}`}
              className={`flex cursor-pointer items-start gap-3 rounded-2xl p-3 ring-1 transition-colors has-[:focus-visible]:outline-2
                has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent ${
                on ? "bg-accent-soft ring-accent" : "bg-white ring-line hover:ring-ink/30"}`}>
              <input type="radio" name="trip-mode" value={m} checked={on} onChange={() => onChange(m)} className="sr-only" />
              <Icon aria-hidden className={`mt-0.5 size-5 shrink-0 ${on ? "text-accent" : "text-muted"}`} />
              <span className="min-w-0">
                <span className={`block text-sm font-semibold ${on ? "text-ink" : "text-slate-700"}`}>{label}</span>
                <span className="mt-0.5 block text-xs leading-snug text-slate-600 [text-wrap:pretty]">{hint}</span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
});
