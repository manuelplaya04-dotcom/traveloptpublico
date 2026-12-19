// "Mejorar mi plan actual": requiere motor (8000) en modo fixture, n8n (5678) y Supabase local, como golden.spec.ts.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { skipTours } from "./tour";

const pageErrors = new Map<object, Error[]>();
test.beforeEach(async ({ page }) => {
  await skipTours(page);
  const errors: Error[] = [];
  pageErrors.set(page, errors);
  page.on("pageerror", (e) => errors.push(e));
});
test.afterEach(({ page }) => {
  expect(pageErrors.get(page)?.map((e) => e.message) ?? []).toEqual([]);
});

async function seriousViolations(page: Page, selector: string): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).include(selector).withTags(["wcag2a", "wcag2aa"]).analyze();
  return violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

async function addCity(dialog: Locator, name: string) {
  await dialog.getByRole("combobox").fill(name);
  await dialog.getByRole("option", { name: new RegExp(`^${name}`) }).first().click();
}

// Etapa 1 completa (caso golden: Orlando 8 + Nueva York 4, 5 viajeros, 08/07/2027, franja 6 a 23) en modo auditoría.
async function openPlanStep(page: Page): Promise<Locator> {
  await page.goto("/");
  await page.getByRole("button", { name: "Armamos tu viaje" }).click();
  await page.getByRole("dialog", { name: "Armemos tu viaje" }).getByText("Mejorar mi plan actual").click();
  const dialog = page.getByRole("dialog", { name: "Mejoremos tu plan" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("radio", { name: /Mejorar mi plan actual/ })).toBeChecked();
  expect(await seriousViolations(page, "dialog")).toEqual([]);

  await addCity(dialog, "Orlando");
  await addCity(dialog, "Nueva York");
  await dialog.getByRole("spinbutton", { name: "Noches en Orlando" }).fill("8");
  await dialog.getByRole("spinbutton", { name: "Noches en Nueva York" }).fill("4");
  await dialog.getByRole("button", { name: "Siguiente" }).click();
  await dialog.getByLabel("Fecha de ida (primera noche)").fill("2027-07-08");
  await dialog.getByLabel("Flexibilidad de ida (días)").fill("1");
  await dialog.getByLabel("Viajeros").fill("5");
  await dialog.getByLabel("Presupuesto total (USD)").fill("21000");
  await dialog.getByRole("button", { name: "Siguiente" }).click();
  await dialog.getByLabel("Salir desde las").selectOption("6");
  await dialog.getByLabel("Llegar hasta las").selectOption("23");
  await dialog.getByRole("button", { name: "Siguiente" }).click();
  await expect(dialog.getByText("Paso 4 de 4")).toBeVisible();
  return dialog;
}

test("el selector de modo se maneja con teclado y volver a 'desde cero' deja el flujo de siempre", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Armamos tu viaje" }).click();
  const scratch = page.getByRole("radio", { name: /Armar viaje desde cero/ });
  await expect(scratch).toBeChecked();
  await scratch.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("radio", { name: /Mejorar mi plan actual/ })).toBeChecked();
  await expect(page.getByRole("dialog", { name: "Mejoremos tu plan" })).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  const dialog = page.getByRole("dialog", { name: "Armemos tu viaje" });
  await expect(dialog.getByText("Paso 1 de 3")).toBeVisible();
});

test("la etapa del plan no avanza vacía, y los links inseguros se rechazan sin romper nada", async ({ page }) => {
  const dialog = await openPlanStep(page);
  await dialog.getByRole("button", { name: "Comparar mi plan" }).click();
  await expect(dialog.getByRole("alert").first()).toHaveText("Cargá al menos un ítem de tu plan.");

  await dialog.getByTestId("plan-add-lodging").click();
  const card = dialog.getByTestId("plan-item-lodging");
  await card.getByTestId("plan-link").fill("http://127.0.0.1/hotel");
  await card.getByTestId("plan-read-link").click();
  await expect(card.getByRole("status")).toContainText("https");
  await card.getByTestId("plan-link").fill("https://www.booking.com/hotel/us/resort-orlando.html?checkin=2027-07-08&checkout=2027-07-16");
  await card.getByTestId("plan-read-link").click();
  await expect(card.getByRole("status")).toContainText("Completamos 3 datos del link");
  await expect(card.getByLabel("Nombre (opcional)")).toHaveValue("Resort Orlando");
  await expect(card.getByLabel("Ciudad")).toHaveValue("ORL"); // pre-llenado desde la etapa 1
  expect(await seriousViolations(page, "dialog")).toEqual([]);
});

test("auditoría del caso golden: ahorro exacto, y re-auditar con penalidad reutiliza las ofertas", async ({ page }) => {
  const dialog = await openPlanStep(page);
  await dialog.getByTestId("plan-add-flight").click();
  const flight = dialog.getByTestId("plan-item-flight");
  await expect(flight.getByLabel(/Desde/)).toHaveValue("EZE");
  await expect(flight.getByLabel(/Hasta/)).toHaveValue("MCO");
  await expect(flight.getByLabel(/Fecha de salida/)).toHaveValue("2027-07-08");
  await flight.getByTestId("plan-price").fill("5.000");

  await dialog.getByTestId("plan-add-lodging").click();
  const lodging = dialog.getByTestId("plan-item-lodging");
  await expect(lodging.getByLabel("Entrada")).toHaveValue("2027-07-08");
  await lodging.getByTestId("plan-price").fill("2.500");

  await dialog.getByRole("button", { name: "Comparar mi plan" }).click();
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  const url = page.url();
  await expect(page.getByTestId("run-status")).toHaveText("done", { timeout: 60_000 });
  await expect(page.getByTestId("best-total")).toHaveText("USD 20,083.62"); // el modo auditoría no mueve el golden

  const panel = page.getByTestId("audit-panel");
  await expect(panel.getByTestId("audit-explanation")).toBeVisible({ timeout: 60_000 });
  const items = panel.getByTestId("audit-item");
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toHaveAttribute("data-verdict", "cheaper");
  await expect(items.nth(0).getByTestId("audit-item-saving")).toHaveText("Ahorrás USD 350.00");
  await expect(items.nth(1)).toHaveAttribute("data-verdict", "cheaper");
  await expect(items.nth(1).getByTestId("audit-item-saving")).toHaveText("Ahorrás USD 632.50");
  await expect(panel.getByTestId("audit-saving")).toHaveText("USD 982.50");
  expect(await seriousViolations(page, "[data-testid=audit-panel]")).toEqual([]);

  // Ya comprado con una penalidad mayor al ahorro: conviene mantenerlo. Misma corrida, sin búsqueda nueva.
  await items.nth(0).getByText("Cambiar precio o estado").click();
  await items.nth(0).getByTestId("audit-edit-status").selectOption("booked");
  await items.nth(0).getByLabel(/Penalidad/).fill("400");
  await panel.getByTestId("audit-recompare").click();
  await expect(items.nth(0)).toHaveAttribute("data-verdict", "keep", { timeout: 30_000 });
  await expect(items.nth(0)).toContainText("La penalidad por cancelar se come el ahorro");
  await expect(panel.getByTestId("audit-saving")).toHaveText("USD 632.50");
  expect(page.url()).toBe(url);

  // Al recargar, el plan editado sigue guardado en este navegador y se vuelve a comparar igual.
  await page.reload();
  await expect(page.getByTestId("audit-item").nth(0)).toHaveAttribute("data-verdict", "keep", { timeout: 60_000 });
});

test("una búsqueda desde cero no muestra el panel de auditoría", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Armamos tu viaje" }).click();
  const dialog = page.getByRole("dialog", { name: "Armemos tu viaje" });
  await dialog.getByTestId("service-flights").click();
  await dialog.getByTestId("service-activities").click();
  await addCity(dialog, "Orlando");
  await addCity(dialog, "Nueva York");
  await dialog.getByRole("spinbutton", { name: "Noches en Orlando" }).fill("8");
  await dialog.getByRole("spinbutton", { name: "Noches en Nueva York" }).fill("4");
  await dialog.getByRole("button", { name: "Siguiente" }).click();
  await dialog.getByLabel(/^Primera noche del viaje/).fill("2027-07-08");
  await dialog.getByLabel("Viajeros").fill("5");
  await dialog.getByRole("button", { name: "Siguiente" }).click();
  await expect(dialog.getByText("Paso 3 de 3")).toBeVisible();
  await dialog.getByRole("button", { name: "Optimizar itinerario" }).click();
  await expect(page.getByTestId("run-status")).toHaveText(/done|infeasible/, { timeout: 60_000 });
  await expect(page.getByTestId("audit-panel")).toHaveCount(0);
});
