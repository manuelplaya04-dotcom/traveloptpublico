import { NextResponse } from "next/server";
import { z } from "zod";
import { planSchema } from "@/lib/audit";
import { engineFetch } from "@/lib/engine";
import { createClient } from "@/lib/supabase/server";

const MAX_BODY_BYTES = 64 * 1024; // mismo tope que el motor
const bodySchema = z.strictObject({ runId: z.uuid(), plan: planSchema });

// La comparación corre CP-SAT (combinaciones de unidades) y quizás el LLM; con el motor en frío puede tardar.
export const maxDuration = 60;

const fail = (status: number, code: string) => NextResponse.json({ code }, { status });

// POST /api/benchmark {runId, plan} → auditoría del plan de la persona contra las ofertas ya guardadas de su búsqueda.
// El plan no se guarda en la base ni entra al pedido: el motor compara y devuelve el reporte. Solo corridas propias
// (el uid sale de la sesión verificada, nunca del navegador).
export async function POST(req: Request) {
  const origin = req.headers.get("origin"); // CSRF: solo desde el propio sitio y como JSON
  if (!origin || origin !== new URL(req.url).origin) return fail(403, "bad_origin");
  if (!req.headers.get("content-type")?.startsWith("application/json")) return fail(415, "json_required");
  const raw = await req.text();
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) return fail(413, "payload_too_large");

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return fail(401, "no_session");

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return fail(400, "invalid_json");
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) return fail(422, "invalid_request");

  let r: Response;
  try {
    r = await engineFetch(`/v1/runs/${parsed.data.runId}/benchmark`, {
      method: "POST", body: JSON.stringify({ uid: user.id, plan: parsed.data.plan }),
    });
  } catch {
    return fail(502, "engine_unavailable");
  }
  const body = await r.json().catch(() => ({ code: "engine_error" }));
  const retryAfter = r.headers.get("Retry-After");
  return NextResponse.json(body, {
    status: r.status,
    headers: { "Cache-Control": "no-store", ...(retryAfter ? { "Retry-After": retryAfter } : {}) },
  });
}
