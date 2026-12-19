import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), connection: async () => {} }));
const { GET } = await import("../app/api/keepalive/route");

const req = (auth?: string) => new Request("https://x/api/keepalive", auth ? { headers: { authorization: auth } } : {});

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://db.example");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "pk_test");
  vi.stubEnv("CRON_SECRET", "");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("keepalive de Supabase (incidente 2026-12-18: proyecto pausado por inactividad)", () => {
  it("hace una lectura mínima por la API REST, que es lo que Supabase cuenta como actividad", async () => {
    const fetchMock = vi.fn(async () => new Response("[]", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const r = await GET(req());
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://db.example/rest/v1/catalog_cities?select=code&limit=1");
    expect(init.headers).toEqual({ apikey: "pk_test" });
  });

  it("si la base no responde, devuelve 503 para que el cron quede en rojo", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("paused"); }));
    expect((await GET(req())).status).toBe(503);
  });

  it("con CRON_SECRET, solo entra el cron de Vercel", async () => {
    vi.stubEnv("CRON_SECRET", "s3");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("[]")));
    expect((await GET(req())).status).toBe(401);
    expect((await GET(req("Bearer otro"))).status).toBe(401);
    expect((await GET(req("Bearer s3"))).status).toBe(200);
  });

  it("vercel.json programa el cron una vez por día (límite del plan Hobby)", () => {
    const cfg = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
    expect(cfg.crons).toEqual([{ path: "/api/keepalive", schedule: "0 9 * * *" }]);
  });
});
