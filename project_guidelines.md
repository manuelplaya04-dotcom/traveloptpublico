# TravelOpt: directivas core del proyecto

**Obligatorias para todo el ciclo de vida del software.** Antes de escribir, generar o modificar cualquier script, nodo o
componente de interfaz, el cambio se verifica contra este documento. `CLAUDE.md` lo declara de lectura obligatoria.

Si una directiva entra en conflicto con un invariante del dominio de `CLAUDE.md` (dinero en centavos, determinismo,
restricciones duras con motivo registrado, golden), **gana el invariante** y la tensión se resuelve con una decisión
explícita registrada abajo, nunca en silencio.

---

## Normativas (texto literal)

### 1. SEGURIDAD Y ARQUITECTURA (OWASP)
Aplica estrictamente los estándares del OWASP API Security Top 10 (2023). Implementa mitigaciones contra BOLA (Broken Object Level Authorization) y BOPLA configurando políticas estrictas de Row Level Security (RLS) en la base de datos SQL (Supabase) para garantizar que un usuario solo acceda y modifique sus propios registros. Previene el consumo ilimitado de recursos ('Unrestricted Resource Consumption') configurando cuotas, paginación y Rate Limiting estricto en los webhooks de n8n y scripts de Python. Para el frontend en Next.js, neutraliza ataques XSS (Cross-Site Scripting) sanitizando los inputs y estableciendo una política Content Security Policy (CSP). Finalmente, bloquea intentos de SSRF (Server Side Request Forgery) validando por lista blanca cualquier URL antes de que el servidor consuma APIs externas.

### 2. BUENAS PRÁCTICAS Y CLEAN CODE
Tu objetivo es escribir código mantenible aplicando estrictamente los principios SOLID y DRY. En el entorno Next.js/React, separa la lógica de negocio de la vista utilizando Custom Hooks y prioriza el uso de React Server Components para reducir el JavaScript enviado al cliente. En Python, aplica tipado estático riguroso (Type Hints) y utiliza librerías como Pydantic para la validación exacta de las estructuras JSON de entrada y salida. En la orquestación visual (n8n), implementa manejo de errores global mediante nodos 'Error Trigger' y asegura que ninguna credencial quede hardcodeada, exigiendo el uso exclusivo de variables de entorno. Evita bloques genéricos de excepciones en el backend; captura siempre errores específicos.

### 3. OPTIMIZACIÓN DE RENDIMIENTO Y ALGORITMOS
Tu prioridad absoluta es minimizar la complejidad algorítmica (Big O) y reducir la latencia de red. Optimiza el motor de procesamiento en Python evitando bucles anidados (O(N^2)); utiliza diccionarios (Hash Maps) para búsquedas en tiempo constante (O(1)) al cruzar datos masivos de vuelos y hoteles. En la base de datos, exige la creación de índices SQL en las columnas de mayor filtrado (fechas, ID de destino) e implementa consultas cacheadas para el historial de clima. En el frontend de Next.js, aplica 'Lazy Loading' (carga diferida) en componentes pesados y optimiza las peticiones a APIs ejecutando llamadas concurrentes con Promise.all() en JavaScript o asyncio.gather() en Python, nunca de forma secuencial.

### 4. RESILIENCIA Y TOLERANCIA A FALLOS
Dado que el orquestador depende de múltiples APIs externas, implementa patrones de 'Circuit Breaker' y 'Exponential Backoff' para gestionar tiempos de espera (Timeouts) y reintentos. Si una API no crítica (ej. clima o actividades) falla o demora más de 4 segundos, el sistema debe aplicar degradación elegante (Graceful Degradation): capturar el error de forma aislada, devolver los datos parciales (ej. vuelos y hoteles) y no quebrar la ejecución global del flujo ni la experiencia del usuario.

---

## Interpretaciones para TravelOpt

- **Credenciales en n8n (norma 2).** El objetivo es que ninguna credencial quede hardcodeada. En n8n se cumple con el
  **almacén de credenciales cifrado** (`N8N_ENCRYPTION_KEY`) y con los nodos **sin acceso a `$env`**
  (`N8N_BLOCK_ENV_ACCESS_IN_NODE=true`). Así un nodo no puede leer todos los secretos del proceso. Las variables de
  entorno son exclusivas para configurar los servicios (motor, n8n, Vercel). La URL del motor no es una credencial: se
  inyecta por entorno al generar los workflows (`scripts/n8n_render.py`).
- **`except Exception` (norma 2).** Se permite solo en un borde que **registra y vuelve a lanzar** la excepción
  (middleware de tamaño de body, marcar la corrida como `failed` si falla el optimizador, propagar el error a quienes
  esperan el mismo dato en el caché), o en la raíz de una **tarea de fondo** que nadie espera (orquestación en proceso,
  reaper): ahí se registra con traza y se deja el estado consistente (corrida `failed`), porque relanzar se perdería.
  Nunca para tragarse un error.
- **Degradación elegante vs. restricciones duras (norma 4 vs. `CLAUDE.md`).** Si el clima falla, las actividades al aire
  libre no se pueden validar contra lluvia y calor. Degradar está permitido, pero **con motivo registrado** en el embudo
  y visible en la interfaz. Nunca se relaja la restricción en silencio. La política exacta está **pendiente de decisión**
  (ver abajo).

---

## Estado de cumplimiento (revisión 2026-12-19, decisión 28)

✅ cumple · ◐ parcial · ☐ pendiente

| Norma | Punto | Estado | Evidencia o hueco |
|---|---|---|---|
| 1 | BOLA/BOPLA con RLS | ✅ | RLS por `auth.uid()`, sin escritura desde el navegador, pgTAP 10/10 |
| 1 | Cuotas y rate limit | ✅ | Auditorías de plan 60/h por usuario (decisión 27). Corridas por usuario, por conexión (IP seudonimizada, decisión 17) y global (Postgres), clima 30/h, n8n con concurrencia, timeout y payload acotados, PostgREST `max_rows` |
| 1 | XSS y CSP | ✅ | React escapa, `safeHref` único en `web/lib/links.ts` (solo https, sin credenciales, sin dominios reservados de relleno; con tests), CSP con nonce por request y `strict-dynamic`, sin `unsafe-inline` en scripts (decisión 9) |
| 1 | SSRF con lista blanca | ✅ | `check_egress` en el cliente HTTP del motor, sin redirecciones, URL del motor validada en n8n |
| 2 | Pydantic en entrada y salida | ✅ | Modelo canónico, `extra="forbid"` en `/v1/runs` (incluido el presupuesto cargado, `BudgetInput`) y en `/v1/runs/{id}/benchmark` (`Plan`, espejado en zod y probado contra `contracts/Plan.schema.json`). Los contratos exportados se prueban contra los modelos (`test_contracts.py`). `CityPlan.name` con patrón de solo letras (sin marcado), espejado en zod |
| 2 | Tipado estático riguroso | ✅ | `mypy` (con plugin de Pydantic y `check_untyped_defs`) sin errores, en el CI y en el gate 3 |
| 2 | Error Trigger global en n8n | ◐ | WF-02 existe; falta la notificación real (necesita la cuenta de email del proyecto, en el deploy). En producción sin n8n: errores de render del navegador a `client_errors` vía el motor (límite por usuario, retención 30 días) |
| 2 | Sin credenciales hardcodeadas | ✅ | Almacén de credenciales de n8n, gitleaks en el CI, gate de secretos en el bundle |
| 2 | Excepciones específicas | ✅ | 5 `except Exception`, todos en bordes que registran y relanzan o en la raíz de tareas de fondo (ver interpretaciones) |
| 2 | Errores específicos en el frontend | ✅ | `RunRequestError` con mensajes por código y `runErrorMessage` compartido por los 3 botones que crean corridas; un error inesperado se registra con traza y la persona ve un mensaje genérico, sin detalles internos. `budget_fx_unavailable` y `budget_out_of_range` con mensaje propio (decisión 28) |
| 2 | Custom Hooks y Server Components | ◐ | Lógica de negocio en `web/lib/` (funciones puras con tests); carga de datos en `web/hooks/` (`useRun`, `useRunData`). Landing y página legal son Server Components; el planner es cliente por diseño (carrito, Realtime) |
| 3 | Hash maps en el motor | ✅ | Revisado: el solver indexa vuelos por (origen, destino, fecha), alojamiento por estadía y actividades por ciudad, y memoiza tramos y estadías compartidos entre esqueletos. Los bucles anidados recorren solo aeropuertos × fechas de un tramo (pocas combinaciones) con búsqueda O(1) |
| 3 | Índices SQL | ✅ | `search_runs (user_id, created_at)`, corridas activas, PK compuestas en ofertas e itinerarios. Revisar al pasar a modo live |
| 3 | Caché del historial de clima | ✅ | `api_cache` por coordenadas, sin vencimiento para el histórico |
| 3 | Lazy loading en el frontend | ✅ | `next/dynamic` en el panel de auditoría (solo corridas con plan), el dashboard por ciudad, el checkout, el detalle del clima y el mapa; la versión de impresión se monta al imprimir. CLS 0 en Optimizar → resultado; accesibilidad auditada con axe-core en los E2E |
| 3 | Re-renders en interacciones de UI | ✅ | Carrusel: el estado de las flechas vive en un subcomponente (scroll pasivo agrupado por frame), la fila no se redibuja. "Ver en mapa": bus fuera de React, solo se redibuja la capa de resaltado del mapa; animación nativa de Leaflet. E2E de integración lista↔mapa (sin requests nuevas, sin tocar la selección, consola limpia). Presupuesto de rendimiento automático en el CI (`web/perf`, decisión 23): falla si el modal pierde cuadros o la portada bloquea el hilo |
| 3 | Llamadas concurrentes | ✅ | `Promise.all` en el planner, `asyncio.gather` en el clima, 5 extracciones en paralelo en n8n |
| 4 | Exponential backoff | ✅ | Reintentos con jitter y respeto de `Retry-After` |
| 4 | Circuit breaker | ✅ | Por proveedor: se abre tras 5 fallas seguidas (red, timeout, 429, 5xx), 30 s de enfriamiento, prueba semiabierta |
| 4 | Timeout de 4 s para APIs no críticas | ✅ | `NONCRITICAL_DEADLINE_S=4` para clima y actividades (extracción y "Ver más"); la consulta sigue en segundo plano y calienta el caché |
| 1 | Cuota de proveedores pagos por uso | ✅ | El presupuesto (monto, moneda, alcance) y el modo del formulario no entran a ninguna clave de caché ni cambian qué se busca; la explicación de "fuera de presupuesto" re-optimiza sobre las ofertas guardadas (decisión 28). La auditoría de un plan no consulta proveedores: compara contra las ofertas ya guardadas de la corrida y el plan nunca entra al pedido ni a una clave de caché (decisión 27). SerpApi (vuelos y hoteles, 250/mes): caché primero (30 min / 24 h), tope de búsquedas por corrida, limitador de cuenta compartido y medidor de cuota (`account.json`); agotada, modo histórico o error controlado `quota_exhausted` (decisión 10) |
| 1 | SSRF en la web | ✅ | Los links del plan se leen en el navegador, sin pedir nada a la red (`lib/planLink.ts`: solo https público, sin IP literal ni dominios reservados; el motor repite la validación). Los fetch del servidor Next van a hosts fijos (tiles OSM; la cotización del dólar la trae el motor, con su lista blanca) o a una lista cerrada de hosts de fotos (`lib/photo.ts`, sin redirecciones, solo imagen, tamaño máximo) |
| 4 | Alertas operativas | ✅ | `app/services/alerts.py`: log JSON + webhook asíncrono (secreto, hosts en lista blanca), throttling de 1 aviso por tipo cada 15 min, contexto sin PII |
| 4 | Degradación elegante | ✅ | Clima o actividades caídos: el motor responde 200, marca `summary.degraded` de forma atómica y el optimizador sigue con vuelos y alojamiento. Advertencias `clima_no_disponible` / `actividades_no_disponibles`, aviso en la interfaz y etiqueta por actividad |

## Decisiones tomadas

1. **Clima caído (2026-10-28):** las actividades al aire libre **se mantienen, marcadas "Clima sin verificar"**
   (`weather_verified: false`), con advertencia en el diagnóstico y aviso en la interfaz. Si fallan las actividades, el
   itinerario sale sin ellas y con aviso. Vuelos y alojamiento siguen siendo críticos: si fallan, la corrida falla.
2. **Producción a costo cero (2026-11-01):** motor en Render Free y **sin n8n en producción**. El motor orquesta en
   proceso (`ORCHESTRATOR=inprocess`) con el mismo flujo y manejo de fallas que WF-01/02/03 (tests en
   `test_orchestrator.py`). Costos aceptados: arranque en frío de ~40 s tras 15 min sin uso (mitigado con `/api/warmup`,
   aviso en la interfaz y UptimeRobot) y sin panel visual de ejecuciones (los logs del motor lo reemplazan). n8n sigue
   en local y se reincorpora con `ORCHESTRATOR=n8n` cuando haya presupuesto.
3. **Privacidad sin datos del responsable (2026-11-01):** el sitio se presenta como herramienta gratuita, sin fines
   comerciales y demostrativa, y no publica nombre ni email del dueño. A cambio, minimiza datos: búsquedas anónimas que
   el motor borra solas a los 30 días (`RETENTION_DAYS`, `purge_older_than`), junto con el registro de uso de APIs y el
   caché vencido. Si el proyecto cobra o se promociona comercialmente, se completa el responsable y revisa un abogado.
4. **Noches por destino (2026-11-01):** el formulario asigna noches exactas a cada ciudad y valida que sumen la duración
   del viaje (antes eran rangos mínimo/máximo). El pedido sale con `min_nights = max_nights`, así que el motor ya no
   explora repartos alternativos. Los valores por defecto usan el reparto del óptimo golden (Orlando 8 + Nueva York 4):
   el óptimo sigue siendo USD 20,083.62 (verificado también con 3 baños: USD 21,636.38). `demo-case.json` sigue siendo
   copia exacta del fixture del motor. Todas las ciudades del catálogo se pueden elegir (hasta 4, tope del contrato);
   las que no tienen datos de demo terminan en "sin opciones" con el motivo en el embudo.
5. **Demo reactiva con datos simulados en el motor (2026-11-01):** se pidió una función `mockFetchResultados` en el
   frontend que inventara resultados según el formulario. **No se hizo así**: el endpoint real (motor) ya está
   conectado, y un mock en el navegador saltearía al optimizador y mostraría totales que no concilian al centavo
   (invariante de dinero) ni respetan las restricciones duras. En su lugar, el motor tiene un proveedor más
   (`app/providers/synthetic.py`, patrón Adapter) que genera vuelos, alojamiento, actividades, clima y traslados para
   cualquier ciudad y fecha, en función de distancias reales, noches, viajeros y estación; determinístico (semilla
   SHA-256 por clave). El fixture se sigue usando para su caso exacto (golden intacto) y para los datos de Orlando y
   Nueva York en otras combinaciones. Los datos se marcan `provider="simulado"` y la interfaz avisa que son de ejemplo.
6. **Fechas vinculadas (2026-11-01):** el formulario guarda ida y duración; la vuelta se deriva (ida + noches) y no
   puede quedar incongruente. Elegir la vuelta recalcula las noches y ajusta la última ciudad. La ida no acepta el
   pasado ni más de 2 años adelante; la vuelta, solo de 1 a 60 noches después de la ida. La "ventana de primera
   noche" del motor se expone como "flexibilidad de ida" (0 a 3 días; el golden usa 1).
7. **Señales de precio sin inventar datos (2026-11-01):** se pidieron precios alternativos por plataforma, "historial de
   precios" y etiquetas de urgencia. Para no mostrar información falsa como si fuera real: las etiquetas salen de la
   propia búsqueda ("Mejor precio" = mínimo del grupo; "En oferta" = ≥ 15% bajo su promedio; "Últimos lugares" =
   asientos o unidades informados por el proveedor), la tendencia compara las fechas consultadas en la corrida (no un
   historial de mercado, que no tenemos) y las plataformas (Skyscanner, Despegar, Aerolíneas, Booking, Google) se ofrecen
   como links de búsqueda para comparar, sin atribuirles precios. Estrellas y puntuación vienen del proveedor; en la
   demo son simuladas y la interfaz lo aclara.
8. **Fase 1 acotada y simulador calibrado (2026-11-01):** el catálogo se limita a 8 ciudades de EE.UU. (Nueva York,
   Orlando, Miami, Filadelfia, Boston, Washington, Chicago, Brooklyn; Brooklyn y Nueva York no se combinan porque
   comparten aeropuertos). Los "sin opciones" venían de imperdibles impuestos por el catálogo que no entraban en las
   noches (Orlando: 5 parques necesitan 8 noches) y del clima plano del fixture (30% de lluvia todos los días). Ahora
   la web pide solo los imperdibles que entran según las noches (tabla medida con el motor) y el simulador se calibra
   al pedido: ≥ 80% de alojamientos con estadía mínima ≤ noches, ≥ 80% de días dentro de la tolerancia de lluvia, el
   catálogo de actividades nunca suma más días que la estadía. Las restricciones duras del motor no se relajan: lo que
   se calibra son los datos de prueba. Garantía cubierta por un fuzz en `test_synthetic.py`. El presupuesto no es
   filtro duro: si no alcanza, se muestra el óptimo con cuánto excede.
9. **V1 costa este, CSP con nonce, sesión temporal y cero datos inventados (2026-11-02):**
   - **CSP:** nonce criptográfico por request en `proxy.ts` (128 bits, `crypto.getRandomValues`) con `'strict-dynamic'`;
     `script-src` sin `'unsafe-inline'`. El nonce es incompatible con el prerenderizado parcial, así que se apagó
     `cacheComponents` y todas las páginas se renderizan por request (`dynamic = "force-dynamic"` en el layout).
     Costo aceptado: la portada ya no se sirve estática desde el CDN. `style-src` conserva `'unsafe-inline'` (atributos
     `style` de React y Leaflet; no ejecutan código).
   - **Sesión:** cookies de Supabase solo de sesión del navegador (`lib/supabase/cookies.ts` quita la expiración que
     `@supabase/ssr` fuerza a 400 días) y `Secure` en HTTPS; el carrito en `sessionStorage`. Al cerrar el navegador la
     sesión desaparece; los datos en la base se borran a los 30 días.
   - **Deportes:** solo información estática real (equipo, liga, estadio) con link a la búsqueda en Ticketmaster; sin
     fechas ni partidos simulados. Todo dato de prueba o simulado lleva el sello "Dato de ejemplo" en su tarjeta.
   - **Alcance:** 7 ciudades de la costa este (se quitó Chicago).
10. **Precios reales con cuota chica (2026-11-03):** vuelos y alojamiento salen de SerpApi (Google Flights y Google
    Hotels) en modo `hybrid`, con una cuota de 250 búsquedas/mes para ambos. Si la cuota se agota, el motor **no
    inventa precios**: sirve la última respuesta real guardada (modo histórico, aviso en la web y antigüedad en cada
    tarjeta, "Cotizado hace X") o, si no hay, falla con `quota_exhausted` y la web pide flexibilizar fechas. Se pidió
    que la regla de baños mínimos aplicara solo a alquileres: **se mantuvo una sola regla** para no mover el golden;
    una habitación de hotel cuenta 1 baño privado (2 habitaciones = 2 baños) y un alquiler sin el dato cuenta el mínimo
    cierto (1). Detalle en `docs/adr/0001-proveedores.md`.
11. **Major release sin datos inventados (2026-11-03):** se pidió erradicar las actividades de ejemplo con Wikidata.
    Wikidata da lugares reales pero **no precios de entrada**; meterlos al optimizador obligaba a inventar montos (o
    tratarlos como gratis), así que se muestran como "Lugares para conocer" sin sumarse al total, y las actividades
    con precio siguen con su sello "Dato de ejemplo". Rutas por calle reales (OSRM) con caché permanente; tarifas de
    valija publicadas solo donde son fijas (EE.UU., 1–2 valijas). Links de solo lectura: tabla
    `shared_itineraries` que solo escribe y lee el motor (RLS sin políticas, token aleatorio, vence con la búsqueda).
    Panel de cuota con doble llave (`NEXT_PUBLIC_ADMIN_MODE` muestra, `ADMIN_MODE` del servidor habilita la ruta).
12. **Fase 1 cerrada sin datos simulados en producción (2026-11-04):** se pidió que el sello "Dato de ejemplo"
    desapareciera de toda la plataforma. Desaparece donde el dato pasó a ser real (en producción, hybrid con clave:
    vuelos, hoteles, actividades con precio publicado o "entrada sujeta a taquilla", traslados sin cotizar). En modo
    fixture se mantiene, porque esos datos son de prueba y quitarles el sello sería presentarlos como reales. Se
    pidieron 20–30 precios curados: entraron 15, los verificables; el resto se muestra como taquilla en vez de un
    número dudoso.
13. **"Ver en mapa" sin estado de React ni geocodificación (2026-11-04):** las tarjetas avisan al mapa por un bus en
    memoria (`web/lib/mapFocus.ts`), no por un estado global: así un clic no redibuja la lista ni el layout, solo la capa
    de resaltado del mapa de esa ciudad. Desde vuelos, el planificador cambia al paso de la ciudad y el mapa toma el
    pedido al montar (una vez, si tiene menos de 10 s). Las coordenadas salen del payload guardado (alojamiento,
    actividades), de la respuesta ya cargada (lugares, eventos de Ticketmaster) o de tablas estáticas (aeropuertos,
    estadios en `web/lib/mapTargets.ts`); sin coordenadas no hay botón. En Leaflet no se llama a `map.stop()` al
    desmontar: después de `remove()` hace `setZoom` sobre un panel borrado y lanza `_leaflet_pos`.
14. **Línea de tiempo por destino y aviso Beta (2026-11-04):** el calendario del checkout
    (`web/components/checkout/ItineraryTimeline.tsx`) se agrupa **por destino**, no por fecha (región común y
    proximidad de Gestalt, chunking: la persona piensa "los días en Orlando, después Nueva York"). Cada grupo muestra
    check-in, check-out y noches; los días se numeran de punta a punta desde el Día 1. Un día va a la ciudad donde se
    duerme; si se duerme en el avión, a la ciudad que se deja ese día; la salida y el regreso van a "En tránsito".
    Etiquetas a partir de los horarios del vuelo (`web/lib/checkout.ts::dayTags`): llegada ≥ 18:00 = "Día de traslado",
    salida ≥ 19:00 del día de check-out = "Último día aprovechable" y llegada con 2 h o más antes del check-in =
    sugerencia de drop-off. **El alojamiento no informa su horario de check-in**: se usa el habitual (15:00) y el texto
    dice "suele ser", sin presentarlo como dato del hotel. Zero-crash: fechas u horas con formato inválido no generan
    días ni etiquetas, el calendario tiene un tope de 120 días y sin fechas muestra un aviso. El selector de destinos
    muestra el alcance de la beta (Costa Este de EE. UU., lista tomada del catálogo) y el buscador ya no sugiere
    ejemplos fuera del catálogo.
15. **Cocina con tres estados y ayudas ⓘ accesibles (2026-11-04):** se pidió un badge "Cocina incluida" y un filtro para
    exigirla. Google Hotels (SerpApi) **no lo informa de forma pareja**: en la respuesta real grabada
    (`engine/tests/contracts/serpapi_google_hotels_nyc.json`) los 10 alquileres temporarios listan "Kitchen" y los 6
    hoteles traen solo un resumen de 6 a 12 comodidades, sin cocina. Por eso `LodgingOffer.kitchen` tiene tres
    estados: `True` si figura (en la lista completa, antes del recorte a 12), `False` solo en alquileres que publican su
    lista y no la incluyen, y `None` (no se sabe) en hoteles sin el dato: que no figure no significa que no tenga.
    `require_kitchen` es un filtro duro en `lodging_rejection` (no cambia el modelo CP-SAT, que recibe candidatos ya
    filtrados): solo pasa `True`, y lo demás queda en el embudo con `lodging.no_kitchen` o `lodging.kitchen_unknown`,
    sin suponer que tienen cocina. Por defecto está apagado y el golden no se mueve. En la práctica deja solo
    alquileres, y en Nueva York (alquiler legal desde 30 noches) suele quedar sin opciones: la ayuda lo explica.
    `InfoTooltip` (`web/components/ui/InfoTooltip.tsx`): se abre con mouse, con foco de teclado y al tocar; Esc
    (sin cerrar el `<dialog>`), tocar afuera, scroll o resize lo cierran. Va en `position: fixed` y se acomoda dentro
    de la pantalla, así un carrusel no lo recorta ni ensancha la tarjeta. Va fuera de los `<label>` para que el nombre
    accesible del campo siga siendo solo la etiqueta. El texto de cada ayuda describe lo que hace el motor (baños por
    habitación, escalas por tramo, valijas por tramo).
16. **Base de la expansión: husos, deduplicación e interfaz (2026-11-06):**
    - **Husos:** `FlightOffer` guarda la hora local (referencia de la interfaz y del optimizador, sin cambios) y, si se
      conoce la zona de ambos aeropuertos, `depart_utc`, `arrive_utc` y `duration_min`. Tabla estática
      `engine/app/data/airport_tz.json` (7.917 aeropuertos, derivada de mwgg/Airports, MIT, porque OurAirports no trae
      zona). Aeropuerto desconocido = `None`, nunca una zona supuesta. Duración ≤ 0: el adapter descarta la oferta y
      avisa (`flight_illogical_duration`). Por ahora solo el adapter real calcula esto: fixture y simulado quedan sin
      duración. **Pendiente para Asia y Oceanía:** el armado de tramos (`skeletons.py`) admite salir el día del check-in
      o el anterior, así que un vuelo que salta un día entero (Los Ángeles → Sídney) todavía no se empareja. La línea de
      tiempo y el `.ics` ya lo soportan.
    - **Deduplicación:** `cached_entry` ya compartía las llamadas en curso, pero dentro del primer pedido: si ese pedido
      se cancelaba, los demás esperaban para siempre (deadlock, reproducido con un test). Ahora la llamada es una tarea
      propia y cada pedido espera con `shield`. Vale por proceso, que alcanza con una instancia en Render.
    - **`run_offers`:** una sola sentencia (`unnest`), atómica, y sin campos nulos en el JSON. **No** se guardan "solo las
      viables": el embudo y las tarjetas explican lo descartado con su motivo, y quitarlo rompería esa transparencia.
    - **Jerarquía de tarjetas:** `DemoBadge` se reemplaza por `CardInfo`, un único ⓘ con procedencia, comodidades, cocina
      y baños; a la vista quedan el precio y el estado principal. **Cambia la decisión 9** ("Dato de ejemplo" visible en
      cada tarjeta): el sello sigue en cada tarjeta, dentro del ⓘ, y el aviso general `fixture-notice` queda siempre a la
      vista. En producción no hay datos simulados, así que el caso real es "Cotizado hace X".
    - **Íconos:** lucide-react en lugar de emojis, con un test que impide volver a agregarlos. Costo: +13,2 KB gzip.
    - **Espera:** `TripPreview` muestra el recorrido y datos estables de los destinos (`lib/cityFacts.ts`) desde el pedido
      guardado, sin esperar al motor. Si no se puede leer el pedido, no se dibuja.
17. **Límite por conexión y cabeceras de aislamiento (2026-11-11):** se pidió un rate limit por IP en las rutas de
    Next (sugerido: Upstash). No se usó un contador en memoria de Vercel (cada instancia tiene el suyo: no limita de
    verdad) ni Upstash (otra cuenta y otro servicio para un dato que Postgres ya maneja con lock transaccional). La web
    calcula `HMAC-SHA256(IP, ENGINE_API_KEY)` recortado a 128 bits, **solo con la IP que pone Vercel** (`x-real-ip`;
    fuera de Vercel los headers se pueden inventar y no hay clave), y la manda al motor en `X-Client-Key`. El motor la
    cuenta en `run_clients` (RLS sin políticas ni GRANT: ni el dueño de la corrida la lee) dentro de la misma
    transacción que los demás límites, con tope `MAX_RUNS_PER_CLIENT_HOUR=20` y 429 `scope: client`. La IP nunca se
    guarda ni viaja; la clave se borra a las 24 h. En header y no en el cuerpo para que web y motor se puedan desplegar
    en cualquier orden. Cabeceras: se suman `Cross-Origin-Opener-Policy` y `Cross-Origin-Resource-Policy: same-origin`
    y más permisos bloqueados; HSTS, `nosniff`, `X-Frame-Options: DENY` y la CSP con nonce ya estaban.
18. **Explicador del embudo con LLM (2026-11-11):** se pidió un LLM que explique los "sin resultados". El modelo es
    **Gemini en el tier gratuito** (`gemini-3.5-flash-lite`, elegido por la persona responsable para mantener costo
    cero): en ese tier Google puede usar lo enviado para mejorar sus productos, así que el payload (`FunnelFacts`,
    `engine/app/explain/facts.py`) lleva solo cantidades por regla, destinos, viajeros y contrafactuales, nunca ids,
    fechas exactas ni presupuesto. Los contrafactuales los calcula el motor (CP-SAT con una restricción aflojada un
    paso, sobre las ofertas guardadas, sin pedir datos nuevos). El texto pasa por un control de integridad
    (`integrity.py`: todo número y código de 3 letras debe estar en los hechos, sin enlaces ni listas, largo acotado);
    si falla, o si el LLM tarda más de 8 s, da 429 o no hay clave, se muestra la explicación por plantillas. Solo se
    cachea el texto que pasó el control (30 días). **Límite conocido del control:** verifica números y códigos, no
    nombres propios en prosa; un destino alternativo inventado lo frena el prompt, no el chequeo.
19. **Catálogo de destinos y reglas legales en la base (2026-11-13):** se pidió mover destinos, actividades y reglas
    legales a tablas (`destinos`, `actividades`, `reglas_legales`). Las tablas van en inglés (`catalog_cities`,
    `catalog_must_do`, `city_legal_rules`) por consistencia con el resto del esquema. Lectura pública con RLS, escritura
    solo `service_role` (el motor sigue siendo el único escritor). Las actividades con **precio curado** siguen en el JSON
    del motor (`engine/app/data/`), validado por contrato: en la base solo está qué actividad es imperdible y en qué
    orden; un test exige que cada imperdible sembrado tenga precio publicado. **Reglas legales:** el motor las lee de
    `city_legal_rules` (caché 10 min). Si la base no responde, **fallo cerrado**: se descartan todos los alquileres
    temporarios y el explicador dice que la norma no se pudo verificar; ese estado no se cachea. Siguen siendo un filtro
    con motivo antes de CP-SAT (invariante), no una restricción dentro del modelo. **Web:** el catálogo se lee en el
    servidor (timeout 2,5 s, memo 5 min) y, si falla, rige `web/lib/catalog.snapshot.ts`; un test obliga a que esa copia
    coincida con la migración. Las ciudades de la Costa Oeste quedan cargadas pero inactivas.
20. **Optimización modular y recorrido guiado (2026-11-13):** se pidió que vuelos, alojamiento y actividades sean
    opcionales. `TripRequest.services` (`Services`: booleanos estrictos, sin campos de más, al menos uno; si no, 422
    "Debes seleccionar al menos un servicio"). Default: todo encendido, así el golden y las corridas viejas no cambian.
    Un módulo apagado deja vacía su parte del plan de consultas: `fetch`/`extract` no llaman al proveedor (cero
    búsquedas pagas). En el solver el bloque no existe: sin tramos aéreos, `StayPlan.lodging = None` o actividades
    vacías; la descomposición sigue siendo exacta y CP-SAT coincide con la fuerza bruta en cada combinación
    (`test_modular.py`). Sin vuelos tampoco se cotizan traslados al aeropuerto. El origen es obligatorio solo con
    vuelos. El explicador recibe `quoted` (hechos v3), afloja solo restricciones de módulos cotizados y el control de
    integridad rechaza un texto que nombre un módulo no cotizado. Web: switches `role="switch"` en el primer paso; las
    preferencias, el itinerario, el checkout y el `.ics` muestran solo lo cotizado. **Recorrido guiado** propio
    (`components/tour/GuidedTour.tsx`, sin dependencias): pasos anclados a `data-tour`, una sola vez por navegador
    (`localStorage`, se marca al empezar; sin almacenamiento legible no se muestra), Esc lo cierra sin cerrar el
    `<dialog>`, foco en la burbuja y vuelta al cerrar. Los E2E que no lo prueban lo marcan como visto (`e2e/tour.ts`).
21. **Rendimiento medido y expansión del catálogo (2026-11-13):** se reportó la interfaz "trabada". Se midió con un
    build de producción, CPU frenada 4x, Long Animation Frames y `<Profiler>` de React (build `--profile`), y se
    instrumentó solo de forma temporal. **Causas:**
    1. Elegir una tarjeta re-renderizaba todo el panel de la ciudad, porque `CityDashboard` se suscribe al carrito.
    2. `toLocaleDateString` y `toLocaleString` con opciones construyen un formateador `Intl` en cada llamada, unas 40
       veces más lento que reutilizarlo, y se llaman por cada fila.
    3. `FitBounds` reencuadraba el mapa dentro del clic y reconstruía la grilla de mosaicos de Leaflet.
    4. Un `?? []` y arrays `center` nuevos rompían el `memo` de tarjetas y marcadores.
    5. `transition-all` con sombras animadas y `backdrop-blur` en capas que se desplazan.

    **Arreglos:**
    - `memo` en los paneles independientes del carrito, con props estabilizadas.
    - Formateadores `Intl` únicos por módulo.
    - Reencuadre solo si un punto sale de la vista, y en el cuadro siguiente.
    - Constantes estables (`NO_TAGS`) y un marcador memoizado con coordenadas primitivas.
    - Utilidad `.lift`: la sombra va en un pseudo-elemento y solo se anima su opacidad.
    - Posiciones por `transform` y sin desenfoque.

    **Resultado** (6 selecciones): bloqueo de ~1.000 a 104–328 ms y peor interacción de ~500 a 160–344 ms; el
    subárbol de la ciudad bajó de 314 a ~148 ms. El arrastre del mapa no bloquea JavaScript, porque Leaflet mueve sus
    capas fuera de React; sus cuadros perdidos en headless son rasterizado por software. La capa de composición propia
    para el mapa se probó, no mostró mejora y se revirtió.

    **Sin virtualización:** la página tiene ~1.300 nodos y el carrusel más grande, 16 tarjetas. Virtualizar rompería la
    impresión, el snap y la semántica de lista sin beneficio medible.

    **Catálogo** (`20261113120000_catalog_scale_up.sql`, idempotente: correrla dos veces deja el estado idéntico):
    - Moneda local ISO 4217, solo informativa (el motor cotiza en USD), y región `europe`.
    - Costa Oeste activa. Londres y París cargadas pero inactivas hasta probarlas de punta a punta.
    - No se siembran hoteles ni atracciones: los hoteles llegan en vivo del proveedor y las atracciones con coordenadas
      salen de Wikidata.

    **Normas legales:**
    - Las Vegas pasa a fuente oficial del condado de Clark: hasta 30 días consecutivos es alquiler temporario y exige
      licencia.
    - París usa un tipo nuevo, `short_term_rental_registration_required`. Toda vivienda entera alquilada a turistas, por
      día, semana o mes, exige número de registro, que el proveedor no informa; se descarta sin importar las noches.
    - Londres no lleva regla: el tope de 90 noches por año es de la propiedad, no de la estadía.

    `SEED_RULES` en el código tiene que coincidir con las migraciones y con la base real (`test_legal.py`,
    `test_pg_cache.py`).
22. **Modal "Armemos tu viaje": velo sin desenfoque (2026-11-13):** se reportó el modal lento. Medido con un build de
    producción y la CPU frenada 4x: al tocar los switches se perdía el 75% de los cuadros y el scroll perdía cuadros
    sin ejecutar JS. Un A/B sin `backdrop-filter` en `dialog::backdrop` bajó los cuadros perdidos a ~6% (switches) y a
    3–4 (scroll), y la peor interacción de 168 a ~90 ms. El desenfoque de toda la pantalla se recalculaba en cada
    repintado: el velo pasó a sólido (55%). **Sin debounce en el buscador:** ya tiene estado local y tipear no
    re-renderiza el modal; demorarlo solo sumaría latencia. La apertura (~55–100 ms en una CPU normal) es el
    `showModal()` nativo, que vuelve inerte la landing; se acepta a cambio del foco atrapado y la accesibilidad del
    `<dialog>`. Pulido:
    - Los switches muestran su descripción completa, con salto de línea.
    - El aviso Beta tiene un renglón por región, armado desde el catálogo.
    - Los contadores muestran la unidad ("4 noches").
    - En el celular, la tarjeta de destino pone el contador en otra fila.
    - El encabezado muestra el nombre del paso.
    - El slider de lluvia usa 0% y 100%.
    - El mensaje "sin resultados" del buscador sale del catálogo (decía "solo Costa Este").
23. **Ruta óptima, fecha mínima, precios en pesos, expansión y presupuesto de rendimiento (2026-11-13):**
    - **Fecha mínima de ida:** la primera noche puede ser desde pasado mañana (`MIN_LEAD_DAYS = 2`). Con menos casi no
      quedan vuelos ni lugar y la búsqueda fallaría gastando cuota. El calendario no ofrece días anteriores y explica
      por qué debajo del campo. El motor repite el control antes de crear la corrida (`422 depart_too_soon`), contado en
      UTC con un día de tolerancia para no rechazar nunca lo que la web acepta. El caso de prueba (`case_key`) queda
      exento porque no busca precios en vivo.
    - **Ruta óptima:** el switch "Optimizar el orden de mi ruta" manda `fixed_order: false`. El motor ya probaba todas
      las permutaciones (hasta 4 ciudades, 24 órdenes) con desempate explícito, así que es determinístico y coincide con
      la fuerza bruta (`test_route_order.py`). **Costo:** probar todos los órdenes multiplica los tramos y las estadías
      a cotizar (2 ciudades: ~el doble de búsquedas; 3: ~5 veces). Con la cuota gratuita de SerpApi (6 búsquedas pagas
      por corrida) casi nunca entra sin caché. Por eso hay un cuarto recorte, `order` (el último que se resigna): si no
      alcanza, se busca solo el orden de la lista y la web lo avisa. El golden no cambia, porque usa orden fijo.
    - **Precios en pesos:** el motor trae dólar tarjeta y MEP de dolarapi.com y los cachea 30 min en `api_cache`
      (`app/services/fx.py`, `GET /v1/fx/ars`). Sigue siendo el único que escribe en la base; Vercel no comparte memoria
      entre instancias. Si la fuente falla, sirve la última cotización de hasta 24 h marcada como vieja; si no hay,
      `503` y la web muestra USD con un aviso. La cotización viaja como centavos de peso por dólar (`int`) y la web
      convierte con enteros (half-up). El motor, CP-SAT y los totales que concilian siguen en USD. El formato es el
      argentino ("$ 1.234.567"), sin centavos porque es una referencia. Dos contextos de React separados: llegar la
      cotización no redibuja ningún precio estando en USD, y cambiar de moneda redibuja solo los componentes con
      precios, una vez. La web ya no llama a dolarapi.com: solo al motor.
    - **Catálogo** (`20261113150000_catalog_global_expansion.sql`, idempotente; probado corriéndola dos veces con el
      mismo hash del estado):
      - Patagonia (4) y costa de Brasil (10) activas. Madrid, Barcelona, Ibiza, Tenerife, Ámsterdam y Brujas cargadas e
        inactivas.
      - Las ciudades que se visitan desde el aeropuerto de otra (Búzios desde Río, Villa La Angostura desde Bariloche)
        llevan `same_area_as` y no se combinan: el motor une ciudades con vuelos, no por tierra. `sameArea` ahora
        también agrupa dos satélites de la misma base.
      - Sin imperdibles sembrados: cada uno necesita un precio publicado y verificable. Las atracciones reales llegan
        de Wikidata.
      - "Islas Canarias" se carga como Tenerife (un archipiélago no es una ciudad). Arapiraca no es costera: se llega
        por Maceió.
      - Origen nuevo: Aeroparque, y "Ezeiza o Aeroparque" (manda los dos aeropuertos), porque los vuelos a la Patagonia
        y a Brasil salen casi siempre de Aeroparque.
    - **Normas legales:** Ámsterdam y Brujas con `short_term_rental_registration_required` y fuente oficial (registro
      en cada anuncio; en Ámsterdam también 4 huéspedes y 30 noches al año, que quedan en la nota porque el registro ya
      descarta todo alquiler). España **sin norma cargada**: el registro único nacional (RD 1312/2024) habría sido
      anulado por el Supremo en mayo de 2026, según fuentes secundarias, y rigen normas de cada comunidad todavía sin
      revisar. Por eso Europa queda inactiva. Patagonia y Brasil sin norma: no se encontró una regla por estadía para
      filtrar, y queda pendiente de revisión legal.
    - **Presupuesto de rendimiento en el CI** (`web/perf/budget.perf.ts`, `npm run perf`): corre contra el build de
      producción, con la CPU frenada 4x por CDP. Mide cuadros perdidos (rAF > 33 ms), el cuadro más largo (Long
      Animation Frames) y la interacción más lenta (Event Timing).

      | Tramo | Umbral | Medición normal | Con el desenfoque reinyectado |
      |---|---|---|---|
      | Switches del modal | < 20% de cuadros perdidos | 0–6% | 34% (falla) |
      | Scroll del modal | < 12% de cuadros perdidos | 0–3% | 17% (falla) |
      | Carga de la portada | < 2 s | 0,3–1,1 s, por la hidratación | solo frena saltos grandes |

      Falta la página de resultados: necesita motor y base en el CI.
    - **Arreglos de tests de punta a punta que ya fallaban:** el anillo de "Ver en mapa" se dibujaba, pero sin su clase.
      Dentro de `pathOptions`, react-leaflet la aplica con `setStyle`, que no asigna clases; ahora va como opción de
      Leaflet. Además, el contexto de celular del test de microcopy no marcaba el recorrido guiado como visto.
24. **Mejoras de una prueba de usabilidad (2026-11-19):**
    - **Cartel falso de "hora mínima":** el formulario armaba cada viaje nuevo con las restricciones del caso de ejemplo
      (`DEMO.constraints`), que traen `earliest_departure_hour: 6` y `latest_arrival_hour: 23`. Ninguna pantalla las
      muestra ni las deja cambiar, pero el motor las aplicaba como filtro duro: los vuelos de madrugada (frecuentes desde
      Ezeiza) quedaban descartados con "Sale antes de tu hora mínima". Ahora las dos son opcionales (`None` = sin
      límite) en el motor y en el contrato, y un viaje nuevo las manda en `null`. El paso de preferencias las muestra como
      "Salir desde las" y "Llegar hasta las" ("Sin límite" por defecto): el filtro existe solo si la persona lo elige. Con
      las mismas ofertas del caso golden y sin franja, el óptimo baja de USD 20,083.62 a 19,868.62 (`test_time_window.py`):
      la franja oculta escondía un viaje más barato. El golden del motor (fixture con 6 y 23) no se mueve, y los E2E
      que lo arman desde el formulario eligen 6:00 y 23:00 como haría una persona. Un pedido guardado sin el campo vale como sin límite.
    - **Detalle de vuelos sin inventar:** Google Flights (SerpApi) informa por segmento la aerolínea, el número de vuelo
      y los aeropuertos, y por escala el aeropuerto, su nombre y la espera. `FlightOffer` suma `segments` y `layovers`,
      opcionales: `None` es no informado (caso de prueba, simulado u ofertas guardadas antes) y la interfaz lo dice
      ("número de vuelo no informado", "aeropuerto no informado"). Un segmento incompleto anula la lista entera (no se
      muestra un itinerario a medias); una escala sin aeropuerto queda con `airport: None`. Retrocompatible: el caché
      guarda la respuesta cruda del proveedor, así que lo ya cacheado se vuelve a leer con el detalle completo.
    - **Fechas de ida y vuelta:** la cabecera del resultado muestra "Ida" y "Vuelta" (días de salida del primer y del
      último vuelo del óptimo) o, sin vuelos cotizados, "Primera noche" y "Check-out". En el carril del itinerario,
      cada vuelo dice qué tramo es (Ida, Interconexión o Vuelta).
    - **Filtro por hora de llegada:** "Llegar antes de" por tramo, sobre las ofertas ya cargadas (no hace búsquedas
      nuevas ni gasta cuota). Si el vuelo elegido queda afuera, **se mantiene** (el total no cambia solo) y un aviso
      ofrece, a un clic, el más barato que llega a tiempo. La hora es la local de llegada.
    - **Aviso Beta minimizable:** botón con `aria-expanded` y `aria-controls`. Al minimizar queda el título, que es
      también la descripción accesible del buscador. Arranca abierto y se recuerda en el navegador
      (`useSyncExternalStore`, siempre abierto en el servidor, en memoria si no hay almacenamiento).
25. **Error Boundary en Safari y frontera de datos (2026-11-21):**
    - **Causa:** `client_errors` de producción registró siempre `Can't find variable: requestIdleCallback` en
      `/runs/...`. `TripPlanner.tsx` precargaba el checkout con `requestIdleCallback`, que Safari (macOS e iOS) no
      implementa: el efecto lanzaba al montar el resultado y React mostraba el Error Boundary. El problema venía de antes
      (`4f07d38`); apareció en la prueba de usabilidad porque la persona usó Safari, y los E2E corren solo en Chromium.
      Mismo tipo de falla en `lib/runs.ts`: `AbortSignal.any` no existe antes de Safari 17.4, y crear la búsqueda
      terminaba en un falso "No pudimos conectarnos".
    - **Arreglo:** `lib/browser.ts` (`onIdle`, `anySignal`) usa la API nativa si existe y, si no, un equivalente. Una
      regla de ESLint prohíbe llamarlas directo fuera de ese archivo. `e2e/safari.spec.ts` quita esas APIs antes de
      cargar la página (Safari actual y anterior a 17.4) y recorre armar el viaje, el resultado y el checkout. Falló
      antes del arreglo con el mismo Error Boundary.
    - **Frontera de datos:** las ofertas de vuelo se validan y normalizan con zod al leerlas de `run_offers`
      (`lib/offers.ts`):
      - Sin lo imprescindible, se descarta la oferta.
      - Lo opcional inválido queda `null` (no informado).
      - Escalas que no coinciden con la cantidad informada no se muestran.
      - Los campos que no espera el contrato se descartan.

      `fmtDay`, `fmtTime` y `dayOffset` aceptan datos ausentes o inválidos ("fecha no informada", "--:--") en vez de
      lanzar. El Error Boundary muestra solo un mensaje amigable y, si hay, el código opaco (`digest`); el mensaje
      técnico va solo a `client_errors`, sin datos del viaje.
26. **Auditoría integral y navegadores (2026-12-04):** se corrió la suite E2E completa en Chromium, WebKit (motor de
    Safari) y Firefox, más un smoke test con la consola limpia. Hallazgos y arreglos en los post-mortems 5 a 7 y 9. Firefox
    no se pudo ejecutar en esta máquina (`browserType.launch: spawn UNKNOWN`, el sistema bloquea el binario descargado);
    no se tocó la configuración de seguridad de Windows. El CI sigue en Chromium y la regla de abajo pide WebKit antes de
    cada release.
27. **"Mejorar mi plan actual": auditoría del plan de la persona (2026-12-19):** se pidió un segundo modo que compare
    un itinerario existente (vuelos, alojamiento, actividades con link, precio, moneda y estado) contra lo que encuentra
    el motor, sin romper "Armar viaje desde cero".
    - **Primero el viaje, después el plan.** El selector de modo (radios nativos, WCAG AA) está al inicio del formulario.
      En modo auditoría los pasos son Destinos, Fechas y viajeros, Preferencias y **Tu plan**: las validaciones de
      siempre (anticipación mínima, noches, normas locales) corren antes de cargar ítems, y cada ítem nuevo llega
      pre-llenado con el próximo tramo o estadía (marcado "pre-llenado").
    - **El plan no entra al pedido.** La web crea una corrida normal con la etapa 1 y guarda el plan en este navegador
      (`localStorage`, por corrida, últimos 10). La página de resultados llama `POST /api/benchmark` →
      motor `POST /v1/runs/{id}/benchmark` (solo el dueño; 409 si la corrida no terminó). El motor compara contra las
      ofertas ya guardadas: **cero consultas a proveedores**, y cambiar solo precio o estado ("Solo mirando" / "Ya
      comprado") reusa todo. Por eso el precio de referencia nunca forma parte de una clave de caché.
    - **Mismas reglas que el optimizador.** Vuelos con `flight_rejection` y `flight_cost` (valijas), alojamiento con las
      combinaciones de unidades de CP-SAT por oferta (`lodging_options`), actividades con el filtro de clima; la entrada en
      boletería no se compara. Códigos de ciudad (NYC) y metropolitanos (BUE = EZE/AEP) equivalen a sus aeropuertos.
    - **Veredictos determinísticos:** *Más barata* si el ahorro es al menos `max(USD 10, 2 %)` del precio del plan
      (`MIN_SAVING_MINOR`, `MIN_SAVING_BPS`); comprado con penalidad conocida, se usa el ahorro neto; con penalidad
      desconocida, el veredicto lleva la advertencia y ese ahorro no se suma al "ahorro posible". *Mejor alternativa*
      solo con una mejora medible sobre datos que la persona cargó (menos escalas, +0,5 de puntuación, cocina cuando se
      exige, cumplir la norma local). *Mantener* con su motivo. *Sin comparación* con el motivo y la lista de datos que
      faltan: un campo que no se cargó viaja como `null` y nunca se completa con un supuesto.
    - **Moneda:** el plan puede estar en USD, ARS o EUR. Se normaliza a centavos de USD con enteros y redondeo half-up:
      ARS al dólar tarjeta (el mismo de `ars_rates`), EUR por cruce oficial EUR/USD de dolarapi (`/v1/cotizaciones`,
      partes por millón). Caché de 30 min y respaldo de 24 h marcado "última guardada"; sin cotización, el ítem queda
      `fx_unavailable`, nunca con una tasa inventada. Un plan todo en USD no consulta nada. La moneda original solo se
      muestra.
    - **Links sin red.** `lib/planLink.ts` lee la URL en el navegador (Google Flights, Skyscanner, Kayak, Despegar,
      Booking, Airbnb, Vrbo, Expedia, GetYourGuide, Viator) y devuelve qué campos detectó y cuáles faltan. El precio
      nunca sale del link. Solo `https://` con host público (sin IP literal, `localhost` ni dominios reservados); el motor
      repite la validación (`PublicLink`) y rechaza con 422.
    - **Explicación:** el LLM recibe solo hechos calculados (`AuditFacts`), sin texto libre de la persona (nombres,
      aerolínea, links). Pasa por `common_violations` (extraído de `integrity.py`, compartido con el embudo) más
      `audit_violations` (prohíbe prometer reembolsos o "cancelar gratis"); si falla, plantilla. Caché por hash de hechos.
    - **Contratos:** `contracts/Plan.schema.json` nuevo; `TripRequest` y `OfferSet` se re-exportaron (estaban desfasados,
      post-mortem 16).
    - Cobertura: 80 tests del motor (veredictos con números exactos, umbrales, penalidad, FX, links inseguros,
      determinismo, integridad del LLM, API, y las 32+ ciudades del catálogo en USD/ARS/EUR con su regla legal), 78 de la
      web (links, montos, pre-llenado, contrato, catálogo completo) y 4 E2E con axe (Chromium y WebKit), incluido el caso
      golden: ahorro exacto de USD 350.00 y USD 632.50, y re-auditar con penalidad sin crear otra búsqueda.
28. **"Armado rápido" y "A medida", con presupuesto por alcance y moneda (2026-12-19):** se pidió separar un armado
    con lo mínimo (ciudades, presupuesto aproximado, fechas) de la personalización fina, conviviendo con "Mejorar mi
    plan actual".
    - **Tres modos en un solo grupo de radios** (`ModeSwitch`, flechas y Espacio, foco visible en la tarjeta):
      *Armado rápido* ("Elegí ciudades, presupuesto aproximado y fechas; el motor arma el viaje."), *A medida* ("Activá
      filtros y personalización fina (escalas, horarios, alojamientos y reglas).") y *Mejorar mi plan actual*. Los pasos
      se definen por clave, no por posición: rápido = Destinos + Fechas y presupuesto; a medida = los 3 de siempre;
      auditoría = a medida + Tu plan.
    - **A medida es el modo por omisión.** Es el flujo que ya cubrían los E2E (regresión cero); el modo elegido se
      recuerda en el navegador (`travelopt:onboarding:v1`, validado con zod campo por campo: un guardado viejo, parcial
      o roto vuelve a A medida / USD / total sin lanzar). La auditoría no se recuerda: es por plan.
    - **Cambiar de modo no toca los datos:** destinos, noches, viajeros, fechas, presupuesto (monto, moneda y alcance) y
      filtros siguen iguales. Solo cambia qué se ve.
    - **Filtros heredados, nunca en silencio.** Si en A medida quedaron condiciones distintas a las de un viaje nuevo
      (escalas, franja horaria, valijas, baños, cocina, lluvia) y se pasa a Armado rápido, se aplican y se listan en un
      aviso con **Limpiar filtros** (vuelve a `DEFAULT_CONSTRAINTS`). Solo cuentan los módulos que se cotizan; `null` y
      `false` son "sin pedir", nunca un filtro. Sin filtros propios, el último paso dice en palabras las condiciones
      estándar (hasta 1 escala, 1 valija, 2 baños) y que las normas de cada ciudad siempre aplican (regla preventiva 1).
    - **Pantalla limpia en Armado rápido:** los servicios se resumen en una línea con "Cambiar" (se despliegan los
      switches; abiertos si no queda ninguno). Plegados no existen en el DOM, así el foco no cae en un control oculto.
    - **Product Tour:** se saltean los pasos cuyo elemento no se ve (`visibleSteps`: existe y tiene cajas), no solo los
      que no existen. En Armado rápido el recorrido es de 2 pasos y nunca apunta a los servicios plegados.
    - **Presupuesto opcional, con alcance y moneda.** Vacío = sin presupuesto (`null`, nunca 0); 0, negativo o no
      numérico se rechaza con mensaje. Moneda USD, ARS, EUR o BRL; alcance "Total del viaje" o "Por persona".
      `TripRequest.budget` (`BudgetInput`, `extra="forbid"`) guarda lo que cargó la persona y `budget_minor` pasa a
      `int | None` (centavos de USD del total; un pedido viejo sin el campo se lee como `None`). USD total manda solo
      `budget_minor`: el pedido queda idéntico al de siempre (golden y claves de caché sin cambios).
    - **La conversión se fija una vez, al crear la corrida** (`services/budget.py::resolve_budget`), y se guarda en el
      pedido: la corrida sigue siendo determinística aunque cambie la cotización. Por persona se multiplica por viajeros
      en la moneda original y se convierte una sola vez (un solo redondeo half-up). ARS al dólar tarjeta; EUR y BRL al
      cruce oficial de dolarapi (`/v1/cotizaciones`, mismo host en lista blanca; `CrossRates`, clave de caché `v2`).
      USD no consulta nada. Sin cotización: 503 `budget_fx_unavailable`; monto fuera de rango: 422
      `budget_out_of_range`, con mensaje propio en la web. Nunca una tasa inventada.
    - **En CP-SAT el presupuesto es una referencia blanda, no una restricción:** el objetivo sigue siendo el costo
      mínimo y ninguna opción se descarta por precio. Después de resolver, `within_budget = budget is None or total <=
      budget`; si el óptimo se pasa, el estado es `over_budget` con el desvío exacto (óptimo − presupuesto). Como el
      óptimo es el más barato que cumple las restricciones duras, si él no entra no entra ninguno: un tope duro
      devolvería "sin resultados" y escondería el precio real.
    - **Costo cero en proveedores:** el presupuesto no entra a ninguna clave de caché ni cambia qué se busca; cambiar de
      modo o de moneda no dispara búsquedas. La ventana de fechas sigue acotada (anticipación mínima hoy + 2 días,
      flexibilidad 0 a 3 días, con la advertencia de que cada día suma búsquedas).
    - **Explicación de "fuera de presupuesto"** (`explain/budget.py`, `GET /v1/runs/{id}/explanation` con
      `kind: "budget"`): re-optimiza sobre las ofertas ya guardadas (sin APIs) y calcula hechos exactos: total por módulo
      (suman el total), y cada ajuste que puede abaratarlo (las mismas palancas del embudo, más "el viaje sin
      actividades" cuando se cotizan) con su total, ahorro y si entra o cuánto sigue faltando, ordenados por total. El
      LLM recibe solo esos hechos; `budget_violations` = `common_violations` + `unquoted_mentions` (extraído de
      `integrity.py`) rechaza cifras o módulos que no estén en los hechos, y si falla queda la plantilla. Trade-off de
      privacidad: a Gemini no se le manda el monto ni la moneda que cargó la persona, solo el mejor total y el desvío.
      Caché de hechos `budget-facts-v1` por corrida.
    - Cobertura: 19 tests del motor (contrato viejo, conversión por alcance y moneda con números exactos, solver sin
      restricción, desglose, ajustes, integridad del LLM, API con dueño, 409 y 503), 12 unitarios de la web (alcance,
      moneda, `null` vs 0, filtros heredados, preferencias viejas o rotas, tour) y 6 E2E con axe: cambio de modo con
      estado y filtros heredados, presupuesto vacío y en cero, presupuesto por persona fuera de alcance (USD 4,000 × 5 vs
      el óptimo golden USD 20,083.62: desvío y explicación con la misma cifra, USD 83.62), guardado viejo sin modo y tour
      en Armado rápido.

---

## Post-mortems y reglas preventivas

Cada falla que llegó a una persona o a un release: qué pasó, por qué, dónde se arregló, qué test la frena y qué regla
evita que vuelva. **Antes de cerrar una iteración se leen las reglas de esta tabla.**

| # | Fecha | Falla | Causa raíz | Arreglo | Test que la frena |
|---|---|---|---|---|---|
| 1 | 2026-11-13 | "Ver en mapa" sin la clase del anillo (E2E rojo) | `className` dentro de `pathOptions`: react-leaflet lo aplica con `setStyle`, que no asigna clases | `CityMap.tsx`: `className` como opción de Leaflet | `golden.spec.ts` (carrusel y mapa) |
| 2 | 2026-11-19 | "Sale antes de tu hora mínima" sin haberla elegido; se perdían vuelos de madrugada | Un viaje nuevo heredaba la franja 6–23 del caso de ejemplo, invisible y aplicada como filtro duro | Franja opcional (`None`) en motor y contrato; preferencias visibles | `test_time_window.py`, `flight-detail.test.ts`, `usability.spec.ts` |
| 3 | 2026-11-21 | Error Boundary en la página de resultados (Safari) | `requestIdleCallback` no existe en Safari; lanzaba dentro de un efecto | `lib/browser.ts` (`onIdle`) + regla de ESLint | `safari.spec.ts`, `browser.test.ts` |
| 4 | 2026-11-21 | Falso "No pudimos conectarnos" al crear la búsqueda (Safari < 17.4) | `AbortSignal.any` no existe; el TypeError se leía como falta de red | `lib/browser.ts` (`anySignal`) + regla de ESLint | `safari.spec.ts`, `browser.test.ts` |
| 5 | 2026-12-04 | El build de producción no hidrataba en Safari en `http://localhost` | `upgrade-insecure-requests` se decidía por tipo de build; WebKit lo aplica también a localhost (Chrome y Firefox no) | `proxy.ts`: CSP y cookie `Secure` según el protocolo del pedido (`isHttps`) | `proxy.test.ts`, suite E2E en WebKit |
| 6 | 2026-12-04 | En Safari, al cerrar el formulario el foco iba al `<body>` y no al botón que lo abrió | Safari no enfoca un botón al hacer clic y el `<dialog>` devuelve el foco a lo que estaba enfocado | `OnboardingLauncher.tsx`: foco explícito al CTA al cerrar | `safari.spec.ts` (emula el clic sin foco) |
| 7 | 2026-12-04 | Datos guardados incompletos o corruptos podían llegar a un componente y lanzar | Itinerarios, clima, traslados, actividades y el pedido de la pantalla de espera se casteaban sin validar | `lib/itineraries.ts`, `lib/offers.ts` y `TripPreview.tsx` con zod; descartan lo inválido | `itineraries.test.ts`, `offers.test.ts` (forma real del motor) |
| 8 | 2026-11-21 | Se gastaron ~54 búsquedas reales de SerpApi en una corrida de E2E | Al matar `uvicorn --reload` en Windows quedan workers `multiprocessing` con el puerto 8000; seguía un motor en modo `hybrid` | Proceso: matar también los workers y verificar el modo antes de testear | Regla 4 (manual) |
| 9 | 2026-12-04 | E2E intermitente en WebKit con la suite completa ("el carrito no confía en precios guardados") | Carrera del test, no de la app: inyectaba el storage apenas se veía el total, pero el carrito guarda su estado en un efecto posterior al pintado y, con carga, lo pisaba | `golden.spec.ts`: espera a que la clave del carrito exista en `sessionStorage` antes de inyectar | El mismo test, en la suite completa de WebKit |
| 10 | 2026-12-09 | Búsqueda Filadelfia + Nueva York + Orlando sin actividades ("No pudimos consultar las actividades") | Wikidata se consultaba ciudad por ciudad, en serie, dentro del plazo de 4 s de los datos no críticos: con 3 ciudades se pasaba y se perdían también las curadas, que no usan la red | `curated.py`: ciudades en paralelo con plazo propio (`PLACES_BUDGET_S`); la que no llega sale sin lugares y la consulta sigue de fondo | `test_curated.py` (Wikidata lento en 3 ciudades, consulta en paralelo) |
| 11 | 2026-12-09 | La explicación decía "aflojar la cocina tampoco alcanza" sin que fuera cierto | Los contrafactuales corrían el optimizador sin los faltantes de la corrida: sin actividades, exigían igual los imperdibles y todo cambio salía imposible | `explain/service.py` usa `degraded_kinds` (el mismo que el optimizador); caché de hechos `v4` | `test_explain.py` (contrafactual con actividades caídas) |
| 12 | 2026-12-09 | Nueva York sin alojamiento con "Exigir cocina" (5 viajeros) | El recorte de cuota "solo hoteles" se aplicaba aunque ningún hotel pudiera cumplir (no informan cocina); además se pagaba la búsqueda de alquileres de NYC, que Local Law 18 descarta entera por debajo de 30 noches | `quota_plan.py`: `rentals` solo si un hotel puede cumplir; `hotels.py`: no se busca un alquiler que la norma descartaría; la explicación cuenta la norma igual (`legal_facts`) | `test_quota_chaos.py`, `test_hotels_serpapi.py`, `test_legal.py` |
| 13 | 2026-12-09 | El primer consejo era "Bajá la cantidad mínima de baños" sin descartes por baños | El consejo genérico de "sin alojamiento" pesaba más que el motivo concreto del embudo | `lib/suggestions.ts`: la fecha imposible suma peso a los descartes de su módulo; el genérico solo si no hay uno concreto | `market.test.ts` |
| 14 | 2026-12-18 | Producción entera caída: la página abría pero ninguna búsqueda andaba | Supabase pausó el proyecto gratuito por 7 días sin actividad de su API (las consultas directas del motor a Postgres no cuentan) y el motor se cuelga al arrancar sin base. Coincidió con un incidente de Render en el plan gratuito, que ocultó la causa | `app/api/keepalive` + cron diario en `vercel.json`: lectura mínima por REST; 503 si la base no responde | `keepalive.test.ts` |
| 15 | 2026-12-19 | Los errores del formulario se anunciaban como una lista rota para lectores de pantalla (axe `listitem`) | `role="alert"` puesto en la `<ul>`: reemplaza el rol de lista y los `<li>` quedan sin padre válido. Ningún E2E corría axe con errores a la vista | `OnboardingModal.tsx`: el rol va en un contenedor y la lista adentro | `audit.spec.ts` (axe con el error de la etapa del plan visible) |
| 16 | 2026-12-19 | `contracts/TripRequest.schema.json` y `OfferSet.schema.json` no tenían la franja horaria opcional ni los segmentos | Se cambiaron los modelos el 2026-11-19 sin re-exportar; ningún test comparaba el JSON con el modelo | Re-exportados; `export_contracts.MODELS` | `test_contracts.py` |

| 17 | 2026-12-19 | El motor local no arrancaba sin `--reload` en Windows (pool de Postgres agotado a los 10 s) | Sin el recargador, uvicorn usa el `ProactorEventLoop` de Windows, que psycopg no soporta en modo asíncrono | Proceso: arrancar el motor local con el comando documentado (`--reload`) | Regla 4 (manual) |

**Reglas preventivas:**
1. **Ningún filtro duro invisible.** Toda restricción que descarta opciones tiene que poder verse y cambiarse en la
   interfaz, o ser `None` (sin límite). Un default de un caso de prueba no se hereda en un pedido real.
2. **APIs del navegador por encima del piso de Next (Safari 16.4) solo vía `lib/browser.ts`**, con reemplazo. ESLint
   prohíbe usarlas directo; si se suma una API nueva, se suma también a la regla.
3. **Toda lectura de la base pasa por la frontera de validación** (`lib/offers.ts`, `lib/itineraries.ts`,
   `tripRequestSchema`). Ningún componente castea un payload (`as T`). Los esquemas se prueban contra la forma real que
   escribe el motor, no contra objetos armados a mano.
4. **Antes de correr E2E, el motor tiene que estar en modo `fixture`** (`curl /healthz` → `"default_mode":"fixture"`) y el
   puerto 8000 sin procesos viejos (incluidos los `multiprocessing.spawn`).
5. **Antes de cada release con cambios de interfaz, la suite E2E corre también en WebKit**
   (`npx playwright test --browser=webkit`), además del smoke test de consola limpia (`e2e/smoke.spec.ts`).
6. **Seguridad según el pedido, no según el build:** CSP, cookies y redirecciones se deciden por el protocolo real del
   pedido. Un build de producción también se sirve en `http://localhost` para probar.
7. **Foco explícito:** al cerrar un diálogo o un panel, el foco vuelve por código al control que lo abrió. No se depende
   de la restauración nativa del navegador.
8. **Un recorte de cuota busca menos, nunca cambia la respuesta.** Antes de sumar o aplicar un recorte, verificar que
   lo que queda pueda cumplir las restricciones duras del pedido; si no, ese recorte no aplica.
9. **Un dato no crítico tiene plazo propio por debajo del plazo total**, y lo que no depende de la red (catálogos
   curados) nunca se pierde porque una consulta externa se demoró. Consultas independientes, en paralelo.
10. **La explicación resuelve el mismo problema que la búsqueda:** mismas ofertas, misma solicitud efectiva y mismos
    faltantes. Si cambia cómo se calculan los hechos, se sube la versión de su caché.
11. **Ante una caída en producción, revisar cada dependencia por separado** (web, motor, base, proveedor) antes de atribuirla a una sola: `npx supabase projects list` muestra si la base está `INACTIVE`. Todo servicio gratuito que se pausa por inactividad necesita un keepalive que use la vía que el proveedor cuenta como actividad.
12. **Un rol ARIA no va sobre un elemento con semántica propia** (`<ul>`, `<button>`, `<table>`): va en un contenedor.
    Los E2E corren axe también con los mensajes de error visibles, no solo con el formulario limpio.
13. **Lo que la persona carga para comparar no entra al pedido ni a una clave de caché de proveedores.** Las
    comparaciones se hacen contra las ofertas ya guardadas; si cambian solo datos de la persona, no hay consulta paga.
14. **Un modelo del contrato que cambia se re-exporta en el mismo commit** (`uv run python -m scripts.export_contracts`);
    `test_contracts.py` lo exige.
15. **Un campo nuevo del contrato es opcional con valor por omisión seguro**, y todo lo que se lee del navegador
    (preferencias, guardados) se valida campo por campo con valor de respaldo: un guardado viejo nunca lanza. `null`
    ("no lo cargó") y `false`/0 ("lo cargó así") se distinguen siempre.
16. **El recorrido guiado apunta solo a lo que se ve.** Un elemento plegado u oculto no es un paso; al sumar un modo
    que esconde controles, se prueba el tour en ese modo.
17. **En Windows, el motor local se arranca con el comando documentado** (`--reload`: psycopg asíncrono no corre en el
    `ProactorEventLoop`); los tests de un
    proveedor con limitador o reintentos anulan `asyncio.sleep` (como `test_fx`), o la suite se cuelga.
