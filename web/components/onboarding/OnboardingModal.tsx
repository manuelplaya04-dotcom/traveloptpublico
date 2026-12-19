"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import ModeSwitch from "@/components/onboarding/ModeSwitch";
import { QuickConditions, ServicesSummary } from "@/components/onboarding/QuickExtras";
import StepDates from "@/components/onboarding/StepDates";
import StepDestinations from "@/components/onboarding/StepDestinations";
import ServiceToggles from "@/components/onboarding/ServiceToggles";
import StepPlan from "@/components/onboarding/StepPlan";
import StepPreferences from "@/components/onboarding/StepPreferences";
import GuidedTour from "@/components/tour/GuidedTour";
import { ONBOARDING_TOUR } from "@/lib/tour";
import Button from "@/components/ui/Button";
import Stepper from "@/components/ui/Stepper";
import { saveAuditPlan, toPlan, validatePlan, type Draft, type Mode } from "@/lib/audit";
import type { Constraints, Services } from "@/lib/contracts";
import {
  buildTripRequest, DEFAULT_CONSTRAINTS, initialState, loadFormPrefs, saveFormPrefs, toggleCity, validate, withCities,
  type CityStop, type OnboardingState,
} from "@/lib/onboarding";
import { COLD_START_AFTER_MS, COLD_START_NOTICE } from "@/lib/format";
import { createRun, runErrorMessage } from "@/lib/runs";

// Pasos de cada modo. "Armado rápido" no muestra los controles finos (escalas, horarios, baños, cocina, lluvia): usa
// las condiciones estándar y avisa si quedaron filtros de "A medida". "Mejorar mi plan actual" suma una etapa al final:
// primero se define el viaje, con las mismas validaciones, y recién después se cargan los ítems del plan.
type StepKey = "destinations" | "dates" | "preferences" | "plan";
const STEPS: Record<Mode, { key: StepKey; label: string }[]> = {
  quick: [{ key: "destinations", label: "Destinos" }, { key: "dates", label: "Fechas y presupuesto" }],
  custom: [{ key: "destinations", label: "Destinos" }, { key: "dates", label: "Fechas y viajeros" },
    { key: "preferences", label: "Preferencias" }],
  audit: [{ key: "destinations", label: "Destinos" }, { key: "dates", label: "Fechas y viajeros" },
    { key: "preferences", label: "Preferencias" }, { key: "plan", label: "Tu plan" }],
};

function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null; // modo privado o almacenamiento bloqueado
  }
}

// Pantalla 2: onboarding en un <dialog> nativo (foco atrapado, Esc cierra, el foco vuelve al CTA).
export default function OnboardingModal({ session, open, onClose }: { session: number; open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  // Sin fecha al prerenderizar (Next no admite `new Date()` en el build): cada apertura llama a resetState, que pone
  // "hoy" ya en el navegador de la persona.
  const [s, setS] = useState<OnboardingState>(() => initialState(""));
  const [mode, setModeState] = useState<Mode>("custom");
  const [items, setItems] = useState<Draft[]>([]);
  const [step, setStep] = useState(0);
  const [shown, setShown] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);
  // La navegación a /runs es una transición: React renderiza la página de resultados sin bloquear este formulario.
  const [navigating, startNavigation] = useTransition();

  // Vuelve TODO el formulario a su estado inicial: datos (hoy, sin destinos), paso, errores y estado de carga.
  function resetState() {
    // El modo y la moneda del presupuesto se recuerdan en este navegador; un guardado viejo, parcial o roto vuelve a
    // los valores por omisión sin romper nada.
    const prefs = loadFormPrefs(browserStorage());
    setS(initialState(undefined, { budgetCurrency: prefs.budgetCurrency, budgetScope: prefs.budgetScope }));
    setModeState(prefs.mode);
    setItems([]);
    setStep(0);
    setShown([]);
    setBusy(false);
    setSlow(false);
  }
  // Cada apertura desde la landing es una sesión nueva. Se ajusta durante el render al cambiar la prop (patrón de
  // React para derivar estado de props), sin efectos ni remontar el <dialog>.
  const [seen, setSeen] = useState(session);
  if (session !== seen) {
    setSeen(session);
    resetState();
  }

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  // Despierta al motor (plan gratuito) mientras la persona completa el formulario; si falla, no importa.
  useEffect(() => {
    if (!open) return;
    const ctl = new AbortController();
    fetch("/api/warmup", { signal: ctl.signal }).catch(() => {});
    return () => ctl.abort();
  }, [open]);

  // Con cacheComponents, Next conserva la landing oculta (<Activity>) al navegar a /runs: sin esto el <dialog>
  // modal seguiría en la capa superior y dejaría inerte la página nueva.
  useEffect(() => {
    const d = ref.current;
    return () => d?.close();
  }, []);

  // Actualizadores estables (useCallback): los pasos los reciben como props y no cambian entre renders.
  const set = useCallback((patch: Partial<OnboardingState>) => setS((prev) => ({ ...prev, ...patch })), []);
  const setC = useCallback(<K extends keyof Constraints>(k: K, v: Constraints[K]) =>
    setS((prev) => ({ ...prev, constraints: { ...prev.constraints, [k]: v } })), []);
  const setCities = useCallback((cities: CityStop[]) => setS((prev) => ({ ...prev, ...withCities(prev, cities) })), []);
  const toggle = useCallback((code: string) => setS((prev) => ({ ...prev, ...toggleCity(prev, code) })), []);
  const setTotal = useCallback((totalNights: number) => set({ totalNights }), [set]);
  const setServices = useCallback((services: Services) => set({ services }), [set]);
  const setOptimizeOrder = useCallback((optimizeOrder: boolean) => set({ optimizeOrder }), [set]);
  const clearFilters = useCallback(() => set({ constraints: DEFAULT_CONSTRAINTS }), [set]);
  // Cambiar de modo conserva todo el viaje (destinos, viajeros, fechas, presupuesto y filtros): solo cambia qué se ve.
  const setMode = useCallback((m: Mode) => { setModeState(m); setShown([]); }, []);

  // Recuerda el modo de armado y cómo se expresa el presupuesto (el modo auditoría no: es por plan).
  useEffect(() => {
    if (!open) return;
    const store = browserStorage();
    const remembered = loadFormPrefs(store);
    saveFormPrefs(store, { mode: mode === "audit" ? remembered.mode : mode, budgetCurrency: s.budgetCurrency,
      budgetScope: s.budgetScope });
  }, [open, mode, s.budgetCurrency, s.budgetScope]);

  const steps = STEPS[mode];
  const stepKey = steps[step]?.key ?? "destinations";
  // Errores de cada paso, en orden. En "Armado rápido" los de preferencias (filtros heredados fuera de rango) se
  // muestran en el último paso, donde está el aviso para limpiarlos.
  const stepErrors = (): string[][] => {
    const trip = validate(s);
    return steps.map(({ key }) => key === "plan" ? validatePlan(items, s.services)
      : key === "dates" && mode === "quick" ? [...trip.dates, ...trip.preferences] : trip[key]);
  };

  function next() {
    const errs = stepErrors()[step];
    setShown(errs);
    if (errs.length === 0) setStep(step + 1);
  }

  // Pedido en curso: cerrar el formulario lo cancela, y una respuesta que llega tarde no navega ni pisa el estado
  // de una sesión nueva (carrera "Optimizar" → Esc → reabrir).
  const inflight = useRef<AbortController | null>(null);
  const handleClose = useCallback(() => {
    inflight.current?.abort();
    inflight.current = null;
    onClose();
  }, [onClose]);
  useEffect(() => () => inflight.current?.abort(), []);

  async function submit() {
    if (busy) return; // doble click: una sola corrida
    const all = stepErrors();
    const firstBad = all.findIndex((errs) => errs.length > 0);
    if (firstBad >= 0) {
      setStep(firstBad);
      setShown(all[firstBad]);
      return;
    }
    const plan = mode === "audit" ? toPlan(items) : null;
    setBusy(true);
    setShown([]);
    const timer = setTimeout(() => setSlow(true), COLD_START_AFTER_MS);
    const ctl = new AbortController();
    inflight.current = ctl;
    try {
      // El plan no viaja en la búsqueda (no entra a ninguna clave de caché de proveedores): queda en este navegador y
      // la página de resultados lo compara contra las ofertas de la corrida.
      const runId = await createRun(buildTripRequest(s), ctl.signal);
      if (ctl.signal.aborted) return;
      if (plan) saveAuditPlan(runId, plan);
      startNavigation(() => router.push(`/runs/${runId}`)); // `busy` sigue activo hasta que se navega
    } catch (e) {
      if (ctl.signal.aborted) return; // cancelado por la persona: no hay nada que mostrar
      setShown([runErrorMessage(e)]);
      setBusy(false);
    } finally {
      if (inflight.current === ctl) inflight.current = null;
      clearTimeout(timer);
      setSlow(false);
    }
  }

  const last = step === steps.length - 1;
  const busyLabel = mode === "audit" ? "Comparando…" : "Optimizando…";
  return (
    <dialog
      ref={ref}
      aria-labelledby="onboarding-title"
      onClose={handleClose}
      onClick={(e) => e.target === ref.current && !busy && handleClose()} // click en el fondo
      className="m-auto w-[calc(100%-2rem)] max-w-2xl rounded-3xl bg-white p-0 text-left text-ink shadow-2xl"
    >
      {/* Alto fijo en pantallas medianas: los pasos no cambian el tamaño del modal (sin saltos). */}
      <div className="flex max-h-[90dvh] flex-col sm:h-[min(90dvh,46rem)]">
        <header className="space-y-6 border-b border-line px-6 pb-6 pt-6 sm:px-8">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 id="onboarding-title" className="font-display text-2xl font-black tracking-tight">
                {mode === "audit" ? "Mejoremos tu plan" : "Armemos tu viaje"}
              </h2>
              <p className="mt-1 text-sm text-muted">Paso {step + 1} de {steps.length} · <span className="font-medium text-ink">{steps[step]?.label}</span></p>
            </div>
            <button type="button" aria-label="Cerrar" disabled={busy} onClick={handleClose}
              className="flex size-9 items-center justify-center rounded-full text-muted hover:bg-surface hover:text-ink">
              ✕
            </button>
          </div>
          <div data-tour="stepper"><Stepper steps={steps.map((x) => x.label)} current={step} /></div>
        </header>

        <div className="flex-1 overflow-y-auto px-6 py-8 sm:px-8">
          {stepKey === "destinations" && (
            <div className="space-y-8">
              <ModeSwitch value={mode} onChange={setMode} />
              {mode === "quick" ? (
                <>
                  <QuickConditions constraints={s.constraints} services={s.services} onClear={clearFilters} showStandard={false} />
                  <ServicesSummary value={s.services} onChange={setServices} />
                </>
              ) : <ServiceToggles value={s.services} onChange={setServices} />}
              <StepDestinations stops={s.cities} totalNights={s.totalNights} optimizeOrder={s.optimizeOrder}
                onChange={setCities} onToggle={toggle} onTotalChange={setTotal} onOptimizeOrder={setOptimizeOrder} />
            </div>
          )}
          {stepKey === "dates" && <StepDates s={s} set={set} />}
          {stepKey === "dates" && mode === "quick" && (
            <div className="mt-8">
              <QuickConditions constraints={s.constraints} services={s.services} onClear={clearFilters} showStandard />
            </div>
          )}
          {stepKey === "preferences" && <StepPreferences c={s.constraints} services={s.services} set={setC} />}
          {stepKey === "plan" && (
            <StepPlan items={items} setItems={setItems} trip={s} services={s.services}
              requireKitchen={s.constraints.require_kitchen ?? false} />
          )}

          {busy && slow && (
            <p role="status" data-testid="cold-start-notice" className="mt-6 rounded-2xl bg-amber-50 p-4 text-sm text-amber-900">
              {COLD_START_NOTICE}
            </p>
          )}
          {shown.length > 0 && (
            // role="alert" en un contenedor y no en la <ul>: en la lista le quita el rol y sus <li> quedan huérfanos (axe).
            <div role="alert" className="mt-6 rounded-2xl bg-red-50 p-4 text-sm text-red-700">
              <ul className="space-y-1">{shown.map((m) => <li key={m}>{m}</li>)}</ul>
            </div>
          )}
        </div>

        <footer className="flex items-center justify-between gap-3 border-t border-line px-6 py-5 sm:px-8">
          {step > 0 ? (
            <Button variant="ghost" disabled={busy} onClick={() => { setShown([]); setStep(step - 1); }}>← Atrás</Button>
          ) : <span />}
          {last ? (
            <Button size="lg" disabled={busy || navigating} aria-busy={busy || navigating} onClick={submit}>
              {(busy || navigating) && <span aria-hidden className="size-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />}
              {busy || navigating ? busyLabel : mode === "audit" ? "Comparar mi plan" : "Optimizar itinerario"}
            </Button>
          ) : (
            <Button size="lg" onClick={next}>Siguiente →</Button>
          )}
        </footer>
        {open && step === 0 && <GuidedTour tour={ONBOARDING_TOUR} />}
      </div>
    </dialog>
  );
}
