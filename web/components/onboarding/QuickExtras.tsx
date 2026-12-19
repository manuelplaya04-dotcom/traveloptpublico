"use client";

import { memo, useId, useState } from "react";
import ServiceToggles from "@/components/onboarding/ServiceToggles";
import Button from "@/components/ui/Button";
import type { Constraints, Services } from "@/lib/contracts";
import { activeFilters, standardConditions } from "@/lib/onboarding";

const NAMES: [keyof Services, string][] = [["flights", "vuelos"], ["lodging", "alojamiento"], ["activities", "actividades"]];

function joinEs(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} y ${items.at(-1)}`;
}

// "Armado rápido": los módulos cotizados en una línea con "Cambiar", que despliega los switches de siempre. Si no queda
// ninguno, se muestran abiertos (con su error). Plegado, el elemento del recorrido guiado no existe: el tour lo saltea.
export const ServicesSummary = memo(function ServicesSummary({ value, onChange }: {
  value: Services; onChange: (next: Services) => void;
}) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const on = NAMES.filter(([k]) => value[k]).map(([, n]) => n);
  const expanded = open || on.length === 0;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-surface px-4 py-3 ring-1 ring-line">
        <p className="text-sm text-ink" data-testid="services-summary">
          Cotizamos {on.length ? <span className="font-semibold">{joinEs(on)}</span> : "nada todavía"}.
        </p>
        <button type="button" aria-expanded={expanded} aria-controls={panel} onClick={() => setOpen(!expanded)}
          className="text-sm font-semibold text-accent hover:underline" data-testid="services-change">
          {expanded ? "Listo" : "Cambiar"}
        </button>
      </div>
      {expanded && <div id={panel}><ServiceToggles value={value} onChange={onChange} /></div>}
    </div>
  );
});

// Qué condiciones usa la búsqueda cuando no se ven los controles finos. Si quedaron filtros de "A medida", se listan con
// "Limpiar filtros" (se aplican: nunca en silencio); si no, las condiciones estándar en palabras.
export const QuickConditions = memo(function QuickConditions({ constraints, services, onClear, showStandard }: {
  constraints: Constraints; services: Services; onClear: () => void; showStandard: boolean;
}) {
  const active = activeFilters(constraints, services);
  if (active.length > 0) {
    return (
      <div role="status" className="space-y-3 rounded-2xl border-l-4 border-amber-500 bg-amber-50 p-4 text-sm text-amber-900"
        data-testid="active-filters">
        <p className="font-semibold">
          {active.length === 1 ? "Tenés 1 filtro de A medida activo" : `Tenés ${active.length} filtros de A medida activos`}:
          se aplican a esta búsqueda.
        </p>
        <ul className="list-disc space-y-0.5 pl-5">{active.map((f) => <li key={f.key}>{f.label}</li>)}</ul>
        <Button variant="secondary" onClick={onClear} data-testid="clear-filters">Limpiar filtros</Button>
      </div>
    );
  }
  const standard = standardConditions(services);
  if (!showStandard || standard.length === 0) return null;
  return (
    <p className="rounded-2xl bg-surface p-4 text-sm text-slate-700 ring-1 ring-line" data-testid="standard-conditions">
      Buscamos con las condiciones estándar: {joinEs(standard)}, y siempre con las normas de cada ciudad. Para cambiarlas,
      elegí <span className="font-semibold">A medida</span>.
    </p>
  );
});
