// "Armado rápido" / "A medida": requiere motor (8000) en modo fixture, n8n (5678) y Supabase local, como golden.spec.ts.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { skipTours } from "./tour";

const PREFS = "travelopt:onboarding:v1";
const pageErrors = new Map<object, Error[]>();
test.beforeEach(async ({ page }) => {
  const errors: Error[] = [];
  pageErrors.set(page, errors);
  page.on("pageerror", (e) => errors.push(e));
});
test.afterEach(({ page }) => {
  expect(pageErrors.get(page)?.map((e) => e.message) ?? []).toEqual([]);
});

async function seriousViolations(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).include("dialog").withTags(["wcag2a", "wcag2aa"]).analyze();
  return violations.filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

async function addCity(dialog: Locator, name: string) {
  await dialog.getByRole("combobox").fill(name);
  await dialog.getByRole("option", { name: new RegExp(`^${name}`) }).first().click();
}

async function openForm(page: Page, prefs?: string): Promise<Locator> {
  if (prefs !== undefined) await page.addInitScript(([k, v]) => localStorage.setItem(k, v), [PREFS, prefs]);
  await page.goto("/");
  await page.getByRole("button", { name: "Armamos tu viaje" }).click();
  const dialog = page.getByRole("dialog", { name: "Armemos tu viaje" });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function goldenCities(dialog: Locator) {
  await addCity(dialog, "Orlando");
  await addCity(dialog, "Nueva York");
  await dialog.getByRole("spinbutton", { name: "Noches en Orlando" }).fill("8");
  await dialog.getByRole("spinbutton", { name: "Noches en Nueva York" }).fill("4");
}

test.describe("con los recorridos ya vistos", () => {
  test.beforeEach(async ({ page }) => skipTours(page));

  test("cambiar entre Armado rápido y A medida conserva el viaje y avisa los filtros heredados", async ({ page }) => {
    const dialog = await openForm(page);
    await expect(dialog.getByRole("radio", { name: /A medida/ })).toBeChecked();
    await expect(dialog.getByText("Activá filtros y personalización fina (escalas, horarios, alojamientos y reglas).")).toBeVisible();
    await goldenCities(dialog);
    await dialog.getByRole("button", { name: "Siguiente" }).click();
    await dialog.getByLabel("Fecha de ida (primera noche)").fill("2027-07-08");
    await dialog.getByLabel("Viajeros").fill("5");
    await dialog.getByTestId("budget-currency").selectOption("EUR");
    await dialog.getByRole("radio", { name: "Por persona" }).check();
    await dialog.getByLabel("Presupuesto por persona (EUR)").fill("3500");
    await dialog.getByRole("button", { name: "Siguiente" }).click();
    await dialog.getByLabel("Llegar hasta las").selectOption("23");
    await dialog.getByRole("button", { name: "← Atrás" }).click();
    await dialog.getByRole("button", { name: "← Atrás" }).click();

    await dialog.getByText("Armado rápido").click();
    await expect(dialog.getByText("Elegí ciudades, presupuesto aproximado y fechas; el motor arma el viaje.")).toBeVisible();
    await expect(dialog.getByText("Paso 1 de 2")).toBeVisible();
    await expect(dialog.getByRole("spinbutton", { name: "Noches en Orlando" })).toHaveValue("8");
    const filters = dialog.getByTestId("active-filters");
    await expect(filters).toContainText("Tenés 1 filtro de A medida activo");
    await expect(filters).toContainText("Llegar hasta las 23:00");
    await expect(dialog.getByTestId("services-summary")).toHaveText("Cotizamos vuelos, alojamiento y actividades.");
    await expect(dialog.getByTestId("service-flights")).toHaveCount(0); // plegado: no queda un control oculto en el foco
    expect(await seriousViolations(page)).toEqual([]);

    await dialog.getByRole("button", { name: "Siguiente" }).click();
    await expect(dialog.getByText("Paso 2 de 2 · Fechas y presupuesto")).toBeVisible();
    await expect(dialog.getByLabel("Viajeros")).toHaveValue("5");
    await expect(dialog.getByLabel("Fecha de ida (primera noche)")).toHaveValue("2027-07-08");
    await expect(dialog.getByLabel("Presupuesto por persona (EUR)")).toHaveValue("3500");
    await dialog.getByTestId("clear-filters").click();
    await expect(dialog.getByTestId("active-filters")).toHaveCount(0);
    await expect(dialog.getByTestId("standard-conditions")).toContainText("hasta 1 escala por tramo");
    expect(await seriousViolations(page)).toEqual([]);

    await dialog.getByRole("button", { name: "← Atrás" }).click();
    await dialog.getByText("A medida", { exact: true }).click();
    await dialog.getByRole("button", { name: "Siguiente" }).click();
    await dialog.getByRole("button", { name: "Siguiente" }).click();
    await expect(dialog.getByText("Paso 3 de 3")).toBeVisible();
    await expect(dialog.getByLabel("Llegar hasta las")).toHaveValue(""); // se limpió de verdad, no solo el aviso
  });

  test("Armado rápido cotiza con un presupuesto vacío y los servicios se cambian desde el resumen", async ({ page }) => {
    const dialog = await openForm(page);
    await dialog.getByText("Armado rápido").click();
    await dialog.getByTestId("services-change").click();
    await dialog.getByTestId("service-activities").click();
    await dialog.getByTestId("services-change").click();
    await expect(dialog.getByTestId("services-summary")).toHaveText("Cotizamos vuelos y alojamiento.");
    await goldenCities(dialog);
    await dialog.getByRole("button", { name: "Siguiente" }).click();
    await dialog.getByLabel("Fecha de ida (primera noche)").fill("2027-07-08");
    await dialog.getByLabel("Viajeros").fill("5");
    const budget = dialog.getByLabel("Presupuesto total (USD)");
    await budget.fill("0");
    await dialog.getByRole("button", { name: "Optimizar itinerario" }).click();
    await expect(dialog.getByText("Indicá un presupuesto mayor a cero.")).toBeVisible();
    await budget.fill("");
    await dialog.getByRole("button", { name: "Optimizar itinerario" }).click();
    await expect(page).toHaveURL(/\/runs\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    await expect(page.getByTestId("run-status")).toHaveText("done", { timeout: 60_000 });
    await expect(page.getByTestId("over-budget")).toHaveCount(0);
    await expect(page.getByText(/del presupuesto/)).toHaveCount(0); // sin presupuesto no hay "te quedan"
  });

  test("presupuesto por persona fuera de alcance: el desvío y su explicación usan la misma cifra", async ({ page }) => {
    const dialog = await openForm(page);
    await goldenCities(dialog);
    await dialog.getByRole("button", { name: "Siguiente" }).click();
    await dialog.getByLabel("Fecha de ida (primera noche)").fill("2027-07-08");
    await dialog.getByLabel("Flexibilidad de ida (días)").fill("1");
    await dialog.getByLabel("Viajeros").fill("5");
    await dialog.getByRole("radio", { name: "Por persona" }).check();
    await dialog.getByLabel("Presupuesto por persona (USD)").fill("4000");
    await dialog.getByRole("button", { name: "Siguiente" }).click();
    await dialog.getByLabel("Salir desde las").selectOption("6");
    await dialog.getByLabel("Llegar hasta las").selectOption("23");
    await dialog.getByRole("button", { name: "Optimizar itinerario" }).click();
    await expect(page).toHaveURL(/\/runs\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    await expect(page.getByTestId("run-status")).toHaveText("done", { timeout: 60_000 });
    await expect(page.getByTestId("best-total")).toHaveText("USD 20,083.62");
    await expect(page.getByTestId("over-budget")).toHaveText("Supera el presupuesto por USD 83.62");
    await expect(page.getByTestId("budget-line")).toHaveText("Tu presupuesto: USD 4,000.00 por persona (USD 20,000.00 para el viaje).");
    const why = page.getByTestId("budget-explanation");
    await expect(why).toContainText("USD 83.62", { timeout: 60_000 });
    await expect(why).toContainText("USD 20,083.62");
    const { violations } = await new AxeBuilder({ page }).include("[data-testid=budget-section]").withTags(["wcag2a", "wcag2aa"]).analyze();
    expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
  });

  test("un guardado anterior sin modo, o roto, abre A medida sin errores", async ({ page }) => {
    for (const raw of ['{"budgetCurrency":"ARS"}', "{no es json", '{"mode":"audit","budgetScope":42}']) {
      const dialog = await openForm(page, raw);
      await expect(dialog.getByRole("radio", { name: /A medida/ })).toBeChecked();
      await expect(dialog.getByText("Paso 1 de 3")).toBeVisible();
      await page.evaluate((k) => localStorage.removeItem(k), PREFS);
    }
  });

  test("el modo elegido se recuerda al volver a abrir", async ({ page }) => {
    let dialog = await openForm(page);
    await dialog.getByText("Armado rápido").click();
    await page.reload();
    await page.getByRole("button", { name: "Armamos tu viaje" }).click();
    dialog = page.getByRole("dialog", { name: "Armemos tu viaje" });
    await expect(dialog.getByRole("radio", { name: /Armado rápido/ })).toBeChecked();
    await expect(dialog.getByText("Paso 1 de 2")).toBeVisible();
  });
});

test("en Armado rápido el recorrido guiado no apunta a los servicios plegados", async ({ page }) => {
  await page.addInitScript((k) => localStorage.setItem(k, JSON.stringify({ mode: "quick" })), PREFS);
  await page.goto("/");
  await page.getByRole("button", { name: "Armamos tu viaje" }).click();
  const tour = page.getByTestId("guided-tour");
  await expect(tour).toContainText("Elegí tus destinos", { timeout: 10_000 });
  await expect(tour).toContainText("1 de 2"); // los servicios plegados no son un paso
  await tour.getByTestId("tour-next").click();
  await expect(tour).toContainText("Paso a paso");
  await expect(tour).toContainText("2 de 2");
});
