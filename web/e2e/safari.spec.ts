// Navegadores sin APIs que Chrome sí tiene. Safari (macOS e iOS) no implementa requestIdleCallback y, antes de la
// 17.4, tampoco AbortSignal.any: la página de resultados mostraba el Error Boundary ("Can't find variable:
// requestIdleCallback", registrado en client_errors de producción). Se simula quitando esas APIs antes de cargar.
import { expect, test, type Page } from "@playwright/test";
import { skipTours } from "./tour";

const asSafari = (page: Page, before174: boolean) => page.addInitScript((old) => {
  const w = window as unknown as Record<string, unknown>;
  delete w.requestIdleCallback;
  delete w.cancelIdleCallback;
  if (old) Object.defineProperty(AbortSignal, "any", { value: undefined, configurable: true });
}, before174);

for (const [name, before174] of [["Safari actual", false], ["Safari anterior a 17.4", true]] as const) {
  test(`${name}: armar el viaje y ver el resultado sin el Error Boundary`, async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await skipTours(page);
  await asSafari(page, before174);
  await page.goto("/");
  await page.getByRole("button", { name: "Armamos tu viaje" }).click();
  const dialog = page.getByRole("dialog", { name: "Armemos tu viaje" });
  await dialog.getByRole("combobox").fill("Miami");
  await dialog.getByRole("option", { name: /^Miami/ }).first().click();
  await dialog.getByRole("button", { name: "Siguiente" }).click();
  await dialog.getByLabel("Fecha de ida (primera noche)").fill("2027-07-08");
  await dialog.getByLabel("Viajeros").fill("2");
  await dialog.getByLabel("Presupuesto total (USD)").fill("8000");
  await dialog.getByRole("button", { name: "Siguiente" }).click();
  await dialog.getByLabel("Baños mínimos").fill("1");
  await dialog.getByRole("button", { name: "Optimizar itinerario" }).click();
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await expect(page.getByTestId("run-status")).toHaveText("done", { timeout: 90_000 });
  await expect(page.getByTestId("best-total")).toBeVisible();
  await page.getByTestId("step-viaje").click(); // el checkout que se precargaba "en tiempo libre"
  await expect(page.getByTestId("timeline")).toBeVisible();
  await expect(page.getByText("Algo salió mal")).toHaveCount(0);
  expect(errors).toEqual([]);
});
}

// Safari no enfoca un botón al hacer clic: al cerrar el <dialog>, el foco volvía al <body> y no al CTA que lo abrió
// (quien navega con teclado o lector de pantalla perdía su lugar). Se emula evitando el foco en el mousedown.
test("Safari: al cerrar el formulario el foco vuelve al botón que lo abrió", async ({ page }) => {
  await page.addInitScript(() => {
    document.addEventListener("mousedown", (e) => {
      if ((e.target as Element | null)?.closest("button")) e.preventDefault();
    }, true);
  });
  await skipTours(page);
  await page.goto("/");
  const cta = page.getByRole("button", { name: "Armamos tu viaje" });
  await cta.click();
  await expect(page.getByRole("dialog", { name: "Armemos tu viaje" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(cta).toBeFocused();
});
