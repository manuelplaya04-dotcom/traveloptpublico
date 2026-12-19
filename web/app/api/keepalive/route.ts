import { NextResponse, connection } from "next/server";

// Supabase pausa los proyectos gratuitos tras 7 días sin actividad de su API, y las consultas directas del motor a
// Postgres no cuentan como actividad. Con la base pausada el motor no arranca y nada funciona (incidente 2026-12-18).
// El cron diario de Vercel (vercel.json) llama acá: una lectura mínima del catálogo público por la API REST.
// Es la misma lectura que ya hace cualquier visitante, así que no expone nada; si CRON_SECRET existe, solo el cron entra.
const TIMEOUT_MS = 10_000;

export async function GET(req: Request) {
  await connection(); // siempre en tiempo de pedido, nunca en el build
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ code: "unauthorized" }, { status: 401 });
  }
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!base || !key) return NextResponse.json({ ok: false, code: "not_configured" }, { status: 503 });
  const ok = await fetch(`${base}/rest/v1/catalog_cities?select=code&limit=1`, {
    headers: { apikey: key }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS),
  }).then((r) => r.ok, () => false);
  // 503 si la base no responde: el cron queda en rojo en Vercel y se ve antes de que se pause.
  return NextResponse.json({ ok }, { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
