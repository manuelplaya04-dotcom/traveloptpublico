"use client";

import { BedDouble, Link2, Plane, Ticket, Trash2, type LucideIcon } from "lucide-react";
import { memo, useCallback, useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import Button from "@/components/ui/Button";
import { CURRENCIES, MAX_ITEMS, newDraft, withLink, type Draft } from "@/lib/audit";
import { cityByCode } from "@/lib/cities";
import type { Services } from "@/lib/contracts";
import type { OnboardingState } from "@/lib/onboarding";
import type { PlanKind } from "@/lib/planLink";

const KINDS: { kind: PlanKind; service: keyof Services; label: string; Icon: LucideIcon }[] = [
  { kind: "flight", service: "flights", label: "Vuelo", Icon: Plane },
  { kind: "lodging", service: "lodging", label: "Alojamiento", Icon: BedDouble },
  { kind: "activity", service: "activities", label: "Actividad", Icon: Ticket },
];
const KIND_LABEL: Record<PlanKind, string> = { flight: "Vuelo", lodging: "Alojamiento", activity: "Actividad" };

type Patch = Partial<Draft>;

// Etapa 2 de "Mejorar mi plan actual": el viaje (destinos, fechas, viajeros) ya está definido, así que cada ítem nuevo
// llega pre-llenado con el próximo tramo o estadía. Cada tarjeta es memo y recibe actualizadores estables: escribir en
// un campo redibuja solo esa tarjeta.
export default function StepPlan({ items, setItems, trip, services, requireKitchen }: {
  items: Draft[];
  setItems: Dispatch<SetStateAction<Draft[]>>;
  trip: Pick<OnboardingState, "origin" | "cities" | "departDate">;
  services: Services;
  requireKitchen: boolean;
}) {
  const update = useCallback((id: string, patch: Patch) =>
    setItems((prev) => prev.map((d) => (d.id === id ? { ...d, ...patch } : d))), [setItems]);
  const replace = useCallback((next: Draft) => setItems((prev) => prev.map((d) => (d.id === next.id ? next : d))), [setItems]);
  const remove = useCallback((id: string) => setItems((prev) => prev.filter((d) => d.id !== id)), [setItems]);
  const cities = useMemo(() => trip.cities.map((c) => ({ code: c.code, name: cityByCode(c.code)?.name ?? c.code })), [trip.cities]);
  const add = (kind: PlanKind) => setItems((prev) => [...prev, newDraft(kind, trip, prev)]);

  return (
    <div className="space-y-6">
      <div>
        <h3 className="font-display text-lg font-bold text-ink">Tu plan actual</h3>
        <p className="mt-1 text-sm text-muted">
          Cargá lo que ya tenés o estás mirando. Si pegás el link, completamos lo que el link dice; lo demás lo completás
          vos. Lo que no sepas dejalo vacío: te decimos qué falta para comparar.
        </p>
      </div>
      {items.length > 0 && (
        <ol className="space-y-4" aria-label="Ítems de tu plan">
          {items.map((d, i) => (
            <li key={d.id}>
              <ItemCard d={d} index={i} cities={cities} requireKitchen={requireKitchen} onUpdate={update}
                onReplace={replace} onRemove={remove} />
            </li>
          ))}
        </ol>
      )}
      <div className="flex flex-wrap gap-2" role="group" aria-label="Agregar al plan">
        {KINDS.filter((k) => services[k.service]).map(({ kind, label, Icon }) => (
          <Button key={kind} variant="secondary" disabled={items.length >= MAX_ITEMS} onClick={() => add(kind)}
            data-testid={`plan-add-${kind}`}>
            <Icon aria-hidden className="size-4" />Agregar {label.toLowerCase()}
          </Button>
        ))}
      </div>
    </div>
  );
}

const inputCls = "mt-1 w-full rounded-xl border border-line bg-white px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-accent";

function Field({ id, label, prefilled, children }: { id: string; label: string; prefilled?: boolean; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="flex items-center gap-2 text-xs font-medium text-slate-700">
        {label}
        {prefilled && <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent">pre-llenado</span>}
      </label>
      {children}
    </div>
  );
}

const ItemCard = memo(function ItemCard({ d, index, cities, requireKitchen, onUpdate, onReplace, onRemove }: {
  d: Draft;
  index: number;
  cities: { code: string; name: string }[];
  requireKitchen: boolean;
  onUpdate: (id: string, patch: Patch) => void;
  onReplace: (next: Draft) => void;
  onRemove: (id: string) => void;
}) {
  const [linkNote, setLinkNote] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const id = (f: string) => `${d.id}-${f}`;
  const set = (f: keyof Draft) => (e: { target: { value: string } }) => onUpdate(d.id, { [f]: e.target.value } as Patch);
  const pre = (f: string) => d.prefilled.includes(f);

  function readLink() {
    const { draft, detected, error } = withLink(d, d.link);
    onReplace(draft);
    setLinkNote(error ? { tone: "error", text: error }
      : { tone: "ok", text: detected.length ? `Completamos ${detected.length} dato${detected.length > 1 ? "s" : ""} del link. El precio cargalo vos.`
        : "El link no trae datos que podamos leer: completalos a mano." });
  }

  const cityField = (
    <Field id={id("city")} label="Ciudad" prefilled={pre("city")}>
      <select id={id("city")} value={d.city} onChange={set("city")} className={inputCls}>
        <option value="">Elegí la ciudad</option>
        {cities.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
      </select>
    </Field>
  );

  return (
    <fieldset className="space-y-4 rounded-2xl p-4 ring-1 ring-line" data-testid={`plan-item-${d.kind}`}>
      <legend className="sr-only">{KIND_LABEL[d.kind]} {index + 1}</legend>
      <div className="flex items-center justify-between gap-2">
        <p aria-hidden className="text-sm font-semibold text-ink">{KIND_LABEL[d.kind]} {index + 1}</p>
        <button type="button" onClick={() => onRemove(d.id)} aria-label={`Quitar ${KIND_LABEL[d.kind].toLowerCase()} ${index + 1}`}
          className="flex size-8 items-center justify-center rounded-full text-muted hover:bg-surface hover:text-ink">
          <Trash2 aria-hidden className="size-4" />
        </button>
      </div>

      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <Field id={id("link")} label="Link (opcional)">
            <input id={id("link")} type="url" inputMode="url" value={d.link} onChange={set("link")} placeholder="https://…"
              className={inputCls} data-testid="plan-link" />
          </Field>
        </div>
        <Button variant="secondary" onClick={readLink} disabled={!d.link.trim()} data-testid="plan-read-link">
          <Link2 aria-hidden className="size-4" />Completar
        </Button>
      </div>
      {linkNote && (
        <p role="status" className={`text-xs ${linkNote.tone === "ok" ? "text-emerald-800" : "text-red-700"}`}>{linkNote.text}</p>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        {d.kind === "flight" && (
          <>
            <Field id={id("origin")} label="Desde (aeropuerto)" prefilled={pre("origin")}>
              <input id={id("origin")} value={d.origin} onChange={set("origin")} maxLength={3} placeholder="EZE"
                autoCapitalize="characters" className={`${inputCls} uppercase`} />
            </Field>
            <Field id={id("destination")} label="Hasta (aeropuerto)" prefilled={pre("destination")}>
              <input id={id("destination")} value={d.destination} onChange={set("destination")} maxLength={3} placeholder="MCO"
                autoCapitalize="characters" className={`${inputCls} uppercase`} />
            </Field>
            <Field id={id("date")} label="Fecha de salida" prefilled={pre("date")}>
              <input id={id("date")} type="date" value={d.date} onChange={set("date")} className={inputCls} />
            </Field>
            <Field id={id("stops")} label="Escalas (si las sabés)">
              <input id={id("stops")} inputMode="numeric" value={d.stops} onChange={set("stops")} className={inputCls} />
            </Field>
          </>
        )}
        {d.kind === "lodging" && (
          <>
            {cityField}
            <Field id={id("name")} label="Nombre (opcional)" prefilled={pre("name")}>
              <input id={id("name")} value={d.name} onChange={set("name")} maxLength={120} className={inputCls} />
            </Field>
            <Field id={id("check_in")} label="Entrada" prefilled={pre("check_in")}>
              <input id={id("check_in")} type="date" value={d.check_in} onChange={set("check_in")} className={inputCls} />
            </Field>
            <Field id={id("check_out")} label="Salida" prefilled={pre("check_out")}>
              <input id={id("check_out")} type="date" value={d.check_out} onChange={set("check_out")} className={inputCls} />
            </Field>
            <Field id={id("lodging_type")} label="Tipo" prefilled={pre("lodging_type")}>
              <select id={id("lodging_type")} value={d.lodging_type} onChange={set("lodging_type")} className={inputCls}>
                <option value="">No sé</option>
                <option value="hotel">Hotel</option>
                <option value="rental">Alquiler temporario</option>
              </select>
            </Field>
            <Field id={id("kitchen")} label="¿Tiene cocina?">
              <select id={id("kitchen")} value={d.kitchen} onChange={set("kitchen")} className={inputCls}>
                <option value="">No sé</option>
                <option value="yes">Sí</option>
                <option value="no">No</option>
              </select>
            </Field>
            <Field id={id("rating")} label="Puntuación de 0 a 10 (opcional)">
              <input id={id("rating")} inputMode="decimal" value={d.rating} onChange={set("rating")} className={inputCls} />
            </Field>
            {requireKitchen && d.kitchen !== "yes" && (
              <p className="text-xs text-amber-800 sm:col-span-2">Pediste cocina: si no confirmás que la tiene, lo vamos a marcar en la comparación.</p>
            )}
          </>
        )}
        {d.kind === "activity" && (
          <>
            {cityField}
            <Field id={id("name")} label="Actividad" prefilled={pre("name")}>
              <input id={id("name")} value={d.name} onChange={set("name")} maxLength={120} placeholder="Magic Kingdom"
                className={inputCls} />
            </Field>
            <Field id={id("date")} label="Fecha (opcional)" prefilled={pre("date")}>
              <input id={id("date")} type="date" value={d.date} onChange={set("date")} className={inputCls} />
            </Field>
          </>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-[1fr_7rem]">
        <Field id={id("price")} label="Precio total para el grupo">
          <input id={id("price")} inputMode="decimal" value={d.price} onChange={set("price")} placeholder="Ej.: 1.250,50"
            className={inputCls} data-testid="plan-price" />
        </Field>
        <Field id={id("currency")} label="Moneda">
          <select id={id("currency")} value={d.currency} onChange={set("currency")} className={inputCls} data-testid="plan-currency">
            {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </Field>
      </div>
      <fieldset>
        <legend className="text-xs font-medium text-slate-700">Estado</legend>
        <div className="mt-1 flex flex-wrap gap-4 text-sm">
          {([["watching", "Solo mirando"], ["booked", "Ya comprado o reservado"]] as const).map(([v, label]) => (
            <label key={v} className="flex cursor-pointer items-center gap-2">
              <input type="radio" name={id("status")} value={v} checked={d.status === v} onChange={() => onUpdate(d.id, { status: v })}
                className="size-4 accent-[var(--color-accent)]" data-testid={`plan-status-${v}`} />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      {d.status === "booked" && (
        <Field id={id("penalty")} label="Penalidad por cancelar (si la sabés, en la misma moneda)">
          <input id={id("penalty")} inputMode="decimal" value={d.penalty} onChange={set("penalty")} className={inputCls} />
        </Field>
      )}
    </fieldset>
  );
});
