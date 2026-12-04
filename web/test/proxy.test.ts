import { describe, expect, it } from "vitest";
import { contentSecurityPolicy, isHttps } from "../proxy";
import { sessionOnly } from "@/lib/supabase/cookies";

// Safari (WebKit) aplica `upgrade-insecure-requests` también a localhost y no guarda cookies `Secure` en http: el build
// de producción servido en http://localhost no hidrataba (pedía los scripts por https) ni guardaba la sesión. Chrome y
// Firefox exceptúan localhost, por eso solo se veía en WebKit. Ahora se decide por el protocolo del pedido.
const req = (url: string, proto?: string) => ({ nextUrl: new URL(url), headers: new Headers(proto ? { "x-forwarded-proto": proto } : {}) });

describe("seguridad según el protocolo del pedido, no según el tipo de build", () => {
  it("https (producción, Vercel) sube recursos a https y marca la cookie Secure", () => {
    expect(isHttps(req("https://travelopt-rho.vercel.app/"))).toBe(true);
    expect(isHttps(req("http://internal/", "https"))).toBe(true); // detrás del proxy de Vercel
    expect(contentSecurityPolicy("n", true)).toContain("upgrade-insecure-requests");
    expect(sessionOnly({ maxAge: 10 }, true)).toEqual({ secure: true });
  });

  it("http://localhost (build de producción local) no fuerza https ni Secure: Safari puede cargar y guardar la sesión", () => {
    const local = req("http://localhost:3000/");
    expect(isHttps(local)).toBe(false);
    expect(contentSecurityPolicy("n", isHttps(local))).not.toContain("upgrade-insecure-requests");
    expect(sessionOnly({ maxAge: 10 }, isHttps(local))).toEqual({});
  });

  it("el resto de la política no depende del protocolo (nonce, strict-dynamic, sin unsafe-inline en scripts)", () => {
    for (const secure of [true, false]) {
      const csp = contentSecurityPolicy("abc", secure);
      expect(csp).toContain("'nonce-abc' 'strict-dynamic'");
      expect(csp).toMatch(/frame-ancestors 'none'/);
      expect(csp.split("; ").find((d) => d.startsWith("script-src"))).not.toContain("unsafe-inline");
    }
  });
});
