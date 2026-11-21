import { afterEach, describe, expect, it, vi } from "vitest";
import { anySignal, onIdle } from "@/lib/browser";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("APIs que Safari no tiene", () => {
  it("onIdle sin requestIdleCallback (Safari): corre con un temporizador y se puede cancelar", () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestIdleCallback", undefined);
    const done = vi.fn();
    onIdle(done);
    vi.advanceTimersByTime(250);
    expect(done).toHaveBeenCalledOnce();
    const never = vi.fn();
    onIdle(never)();
    vi.advanceTimersByTime(250);
    expect(never).not.toHaveBeenCalled();
  });

  it("onIdle con requestIdleCallback (Chrome) lo usa y cancela con cancelIdleCallback", () => {
    const ric = vi.fn(() => 7);
    const cic = vi.fn();
    vi.stubGlobal("requestIdleCallback", ric);
    vi.stubGlobal("cancelIdleCallback", cic);
    onIdle(() => undefined)();
    expect(ric).toHaveBeenCalledOnce();
    expect(cic).toHaveBeenCalledWith(7);
  });

  it("anySignal sin AbortSignal.any (Safari < 17.4): se aborta con la primera señal, con su motivo", () => {
    const original = Object.getOwnPropertyDescriptor(AbortSignal, "any")!;
    Object.defineProperty(AbortSignal, "any", { value: undefined, configurable: true });
    try {
      const a = new AbortController();
      const b = new AbortController();
      const s = anySignal([a.signal, b.signal]);
      expect(s.aborted).toBe(false);
      b.abort("timeout");
      expect([s.aborted, s.reason]).toEqual([true, "timeout"]);
      const pre = new AbortController();
      pre.abort("ya");
      expect(anySignal([pre.signal, a.signal]).reason).toBe("ya");
    } finally {
      Object.defineProperty(AbortSignal, "any", original);
    }
  });
});
