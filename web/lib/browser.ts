// APIs del navegador que no están en todos los navegadores que soportamos. Cada una se usa con su reemplazo
// equivalente: Safari (macOS e iOS) no tiene requestIdleCallback y, antes de la 17.4, tampoco AbortSignal.any. Llamarlas
// sin verificar lanzaba un ReferenceError/TypeError que, dentro de un efecto, mostraba el Error Boundary.

type IdleWindow = { requestIdleCallback?: (cb: () => void) => number; cancelIdleCallback?: (id: number) => void };

/** Corre `cb` cuando el navegador está libre (o en un momento, si no sabe avisarlo). Devuelve cómo cancelarlo. */
export function onIdle(cb: () => void, fallbackDelayMs = 200): () => void {
  const w = globalThis as IdleWindow;
  if (typeof w.requestIdleCallback === "function" && typeof w.cancelIdleCallback === "function") {
    const id = w.requestIdleCallback(cb);
    return () => w.cancelIdleCallback?.(id);
  }
  const t = setTimeout(cb, fallbackDelayMs);
  return () => clearTimeout(t);
}

/** Una señal que se aborta cuando se aborta cualquiera de las dadas (AbortSignal.any, con reemplazo). */
export function anySignal(signals: AbortSignal[]): AbortSignal {
  const native = (AbortSignal as { any?: (s: AbortSignal[]) => AbortSignal }).any;
  if (typeof native === "function") return native.call(AbortSignal, signals);
  const ctl = new AbortController();
  for (const s of signals) {
    if (s.aborted) {
      ctl.abort(s.reason);
      break;
    }
    s.addEventListener("abort", () => ctl.abort(s.reason), { once: true, signal: ctl.signal });
  }
  return ctl.signal;
}
