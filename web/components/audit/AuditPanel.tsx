"use client";

import { ClipboardCheck, Sparkles } from "lucide-react";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import Alert, { AlertIcon } from "@/components/ui/Alert";
import Button from "@/components/ui/Button";
import ExternalIcon from "@/components/ui/ExternalIcon";
import {
  CURRENCIES, fmtOriginal, loadAuditPlan, MISSING_LABEL, parseAmount, parseReport, REASON_TEXT, saveAuditPlan,
  VERDICT_LABEL, type AuditReport, type Currency, type ItemAudit, type ItemStatus, type Plan, type PlanItem,
} from "@/lib/audit";
import { safeHref } from "@/lib/links";
import { fmtMinor } from "@/lib/money";

const TIMEOUT_MS = 60_000; // CP-SAT de las combinaciones de unidades + posible arranque en frío del motor

const VERDICT_STYLE: Record<ItemAudit["verdict"], string> = {
  cheaper: "bg-emerald-100 text-emerald-900",
  better: "bg-sky-100 text-sky-900",
  keep: "bg-slate-100 text-slate-800",
  no_comparison: "bg-amber-100 text-amber-900",
};

// Re-auditar: solo precio, moneda, estado y penalidad. El viaje y las ofertas no cambian, así que el motor compara contra
// lo ya guardado y no hace ninguna consulta paga.
type Edit = { price: string; currency: Currency; status: ItemStatus; penalty: string };
const minorText = (m: number | null) => (m === null ? "" : `${Math.trunc(m / 100)},${String(m % 100).padStart(2, "0")}`);
const toEdit = (i: PlanItem): Edit => ({ price: minorText(i.price_minor), currency: i.currency, status: i.status,
  penalty: minorText(i.penalty_minor) });

type State = { status: "loading" } | { status: "ready"; report: AuditReport } | { status: "error"; message: string };

const ERROR_TEXT: Record<string, string> = {
  rate_limited: "Hiciste muchas comparaciones seguidas: esperá un minuto y probá de nuevo.",
  run_not_found: "Esta búsqueda ya no está disponible.",
};

async function fetchReport(runId: string, plan: Plan, signal: AbortSignal): Promise<AuditReport> {
  const r = await fetch("/api/benchmark", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ runId, plan }), signal,
  });
  const body = await r.json().catch(() => null);
  if (!r.ok) throw new Error(ERROR_TEXT[(body as { code?: string } | null)?.code ?? ""] ?? "No pudimos comparar tu plan ahora.");
  const report = parseReport(body);
  if (!report) throw new Error("No pudimos comparar tu plan ahora.");
  return report;
}

// Auditoría del plan de la persona contra las ofertas de su búsqueda. Solo aparece si esta corrida se creó en modo
// "Mejorar mi plan actual" (el plan quedó guardado en este navegador). Carga diferida desde RunView.
export default function AuditPanel({ runId }: { runId: string }) {
  // Se monta solo en el navegador (ssr: false en RunView): el plan guardado se lee al iniciar el estado, sin efectos.
  const [plan, setPlan] = useState<Plan | null>(() => loadAuditPlan(runId));
  const [edits, setEdits] = useState<Record<string, Edit>>(() =>
    Object.fromEntries((plan?.items ?? []).map((i) => [i.id, toEdit(i)])));
  const [state, setState] = useState<State>({ status: "loading" });
  const inflight = useRef<AbortController | null>(null);

  const compare = useCallback((p: Plan) => {
    inflight.current?.abort();
    const ctl = new AbortController();
    inflight.current = ctl;
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    fetchReport(runId, p, ctl.signal)
      .then((report) => { if (inflight.current === ctl) setState({ status: "ready", report }); })
      .catch((e: unknown) => {
        if (inflight.current !== ctl) return; // una comparación más nueva ya la reemplazó
        setState({ status: "error", message: e instanceof Error && e.name !== "AbortError" ? e.message : "La comparación tardó demasiado." });
      })
      .finally(() => clearTimeout(timer));
  }, [runId]);

  const initial = useRef(plan);
  useEffect(() => {
    if (initial.current) compare(initial.current);
    return () => inflight.current?.abort();
  }, [compare]);

  const onEdit = useCallback((id: string, patch: Partial<Edit>) =>
    setEdits((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } })), []);

  if (!plan) return null;

  const invalid = plan.items.filter((i) => {
    const e = edits[i.id];
    return e && ((e.price.trim() && parseAmount(e.price) === null) || (e.penalty.trim() && parseAmount(e.penalty) === null));
  }).map((i) => i.id);

  function recompare() {
    if (!plan || invalid.length) return;
    const next: Plan = { items: plan.items.map((i) => {
      const e = edits[i.id];
      return e ? { ...i, price_minor: parseAmount(e.price), currency: e.currency, status: e.status,
        penalty_minor: e.status === "booked" ? parseAmount(e.penalty) : null } : i;
    }) };
    setPlan(next);
    saveAuditPlan(runId, next);
    setState({ status: "loading" });
    compare(next);
  }

  const report = state.status === "ready" ? state.report : null;
  const byId = new Map(report?.items.map((r) => [r.id, r]));
  return (
    <section aria-labelledby="audit-title" className="space-y-6 rounded-3xl bg-surface p-6 ring-1 ring-line sm:p-8"
      data-testid="audit-panel" aria-busy={state.status === "loading"}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 id="audit-title" className="flex items-center gap-2 font-display text-2xl font-black text-ink">
            <ClipboardCheck aria-hidden className="size-6 text-accent" />Auditoría de tu plan
          </h2>
          <p className="mt-1 text-sm text-muted">Comparamos cada ítem con las opciones de esta búsqueda que cumplen tus condiciones.</p>
        </div>
        {report && (
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm" data-testid="audit-totals">
            <dt className="text-muted">Tu plan (con precio)</dt>
            <dd className="text-right font-semibold tabular-nums text-ink">{fmtMinor(report.totals.plan_minor)}</dd>
            <dt className="text-muted">Ahorro posible</dt>
            <dd className="text-right font-semibold tabular-nums text-emerald-800" data-testid="audit-saving">
              {fmtMinor(report.totals.potential_saving_minor)}
            </dd>
          </dl>
        )}
      </div>

      {state.status === "loading" && <p role="status" className="animate-pulse text-sm text-muted">Comparando tu plan…</p>}
      {state.status === "error" && <Alert tone="warning">{state.message}</Alert>}
      {report && (
        <div className="rounded-2xl bg-white p-4" data-testid="audit-explanation">
          <p className="text-sm text-ink">{report.explanation.text}</p>
          <p className="mt-1 flex items-center gap-1 text-xs text-muted">
            {report.explanation.source === "ai"
              ? <><Sparkles aria-hidden className="size-3.5" />Redactado con IA (Gemini) a partir de los cálculos del motor.</>
              : "Resumen automático a partir de los cálculos del motor."}
          </p>
          {report.fx?.stale && <p className="mt-1 text-xs text-amber-800">La cotización usada es la última guardada (la fuente no respondió).</p>}
        </div>
      )}

      <ol className="space-y-4" aria-label="Ítems auditados">
        {plan.items.map((item, i) => (
          <li key={item.id}>
            <ItemResult index={i} result={byId.get(item.id)} edit={edits[item.id]} invalid={invalid.includes(item.id)}
              onEdit={onEdit} />
          </li>
        ))}
      </ol>
      <div className="flex justify-end">
        <Button onClick={recompare} disabled={state.status === "loading" || invalid.length > 0} data-testid="audit-recompare">
          Volver a comparar
        </Button>
      </div>
    </section>
  );
}

const inputCls = "mt-1 w-full rounded-xl border border-line bg-white px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-accent";

const ItemResult = memo(function ItemResult({ index, result, edit, invalid, onEdit }: {
  index: number;
  result: ItemAudit | undefined;
  edit: Edit | undefined;
  invalid: boolean;
  onEdit: (id: string, patch: Partial<Edit>) => void;
}) {
  if (!result || !edit) {
    return <div className="h-32 animate-pulse rounded-2xl bg-white" aria-hidden />;
  }
  const r = result;
  const id = (f: string) => `audit-${r.id}-${f}`;
  const original = r.original_minor !== null && r.original_minor !== undefined ? fmtOriginal(r.original_minor, r.currency) : null;
  const option = r.verdict === "better" ? r.better : r.cheapest;
  const href = safeHref(option?.deeplink);
  const diff = option && r.baseline_minor !== null && r.baseline_minor !== undefined ? option.cost_minor - r.baseline_minor : null;

  return (
    <article className="space-y-3 rounded-2xl bg-white p-4 ring-1 ring-line" data-testid="audit-item" data-verdict={r.verdict}
      aria-labelledby={id("title")}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 id={id("title")} className="text-sm font-semibold text-ink">{index + 1}. {r.label}</h3>
        <span className={`rounded-full px-3 py-1 text-xs font-semibold ${VERDICT_STYLE[r.verdict]}`} data-testid="audit-verdict">
          {VERDICT_LABEL[r.verdict]}
        </span>
      </div>

      <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
        <div className="flex justify-between gap-2">
          <dt className="text-muted">Tu precio</dt>
          <dd className="text-right tabular-nums text-ink">
            {r.baseline_minor !== null && r.baseline_minor !== undefined ? fmtMinor(r.baseline_minor) : "Sin precio"}
            {original && <span className="block text-xs text-muted">{original}</span>}
          </dd>
        </div>
        {option && (
          <div className="flex justify-between gap-2">
            <dt className="text-muted">{r.verdict === "better" ? "Mejor alternativa" : "Más barata encontrada"}</dt>
            <dd className="text-right tabular-nums text-ink">
              {fmtMinor(option.cost_minor)}
              {diff !== null && diff !== 0 && (
                <span className={`block text-xs ${diff < 0 ? "text-emerald-800" : "text-slate-600"}`}>
                  {diff < 0 ? `${fmtMinor(-diff)} menos` : `${fmtMinor(diff)} más`}
                </span>
              )}
            </dd>
          </div>
        )}
      </dl>

      {option && (
        <p className="text-sm text-slate-700">
          {option.label}{r.verdict === "better" && r.improvement ? ` · ${r.improvement}` : ""}
          {href && (
            <a href={href} target="_blank" rel="noopener noreferrer"
              className="ml-2 inline-flex items-center gap-1 font-semibold text-accent hover:underline">
              Ver opción<ExternalIcon /><span className="sr-only"> (se abre en otra pestaña)</span>
            </a>
          )}
        </p>
      )}
      {r.verdict === "cheaper" && r.saving_minor !== null && r.saving_minor !== undefined && (
        <p className="text-sm font-medium text-emerald-800" data-testid="audit-item-saving">
          Ahorrás {fmtMinor(r.saving_minor)}
          {r.status === "booked" && r.net_saving_minor !== null && r.net_saving_minor !== undefined && ` (neto: ${fmtMinor(r.net_saving_minor)})`}
        </p>
      )}
      {r.reason && <p className="text-sm text-slate-700">{REASON_TEXT[r.reason] ?? ""}{r.missing.length > 0 &&
        `: ${r.missing.map((m) => MISSING_LABEL[m] ?? m).join(", ")}`}.</p>}
      {r.tradeoffs.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-sm text-slate-700">{r.tradeoffs.map((t) => <li key={t}>{t}</li>)}</ul>
      )}
      {r.alerts.map((a) => (
        <p key={a.code} className="flex items-start gap-2 rounded-xl bg-amber-50 p-2 text-sm text-amber-900" data-testid="audit-alert">
          <span className="text-amber-600"><AlertIcon tone="warning" className="size-4" /></span>{a.text}
        </p>
      ))}

      <details className="text-sm">
        <summary className="cursor-pointer font-medium text-accent">Cambiar precio o estado</summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_7rem_1fr]">
          <div>
            <label htmlFor={id("price")} className="text-xs font-medium text-slate-700">Precio total</label>
            <input id={id("price")} inputMode="decimal" value={edit.price} onChange={(e) => onEdit(r.id, { price: e.target.value })}
              aria-invalid={invalid} className={inputCls} data-testid="audit-edit-price" />
          </div>
          <div>
            <label htmlFor={id("currency")} className="text-xs font-medium text-slate-700">Moneda</label>
            <select id={id("currency")} value={edit.currency} onChange={(e) => onEdit(r.id, { currency: e.target.value as Currency })}
              className={inputCls}>
              {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor={id("status")} className="text-xs font-medium text-slate-700">Estado</label>
            <select id={id("status")} value={edit.status} onChange={(e) => onEdit(r.id, { status: e.target.value as ItemStatus })}
              className={inputCls} data-testid="audit-edit-status">
              <option value="watching">Solo mirando</option>
              <option value="booked">Ya comprado o reservado</option>
            </select>
          </div>
          {edit.status === "booked" && (
            <div className="sm:col-span-3">
              <label htmlFor={id("penalty")} className="text-xs font-medium text-slate-700">Penalidad por cancelar (si la sabés)</label>
              <input id={id("penalty")} inputMode="decimal" value={edit.penalty} onChange={(e) => onEdit(r.id, { penalty: e.target.value })}
                className={inputCls} />
            </div>
          )}
          {invalid && <p role="alert" className="text-xs text-red-700 sm:col-span-3">Revisá el monto: no es un número válido.</p>}
        </div>
      </details>
    </article>
  );
});
