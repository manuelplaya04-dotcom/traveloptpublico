// Smoke operativo: los flujos principales de punta a punta, con la consola limpia (ni excepciones ni errores de
// consola, que los E2E de cada función no miran). Corre en el mismo build de producción que la suite.
import { expect, test, type Page } from "@playwright/test";
import { skipTours } from "./tour";

function watchConsole(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`excepción: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") problems.push(`consola: ${m.text().slice(0, 200)}`); });
  return problems;
}

test("smoke: portada, formulario, resultado, cada paso, checkout y link compartido sin errores", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const problems = watchConsole(page);
  await skipTours(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Armamos tu viaje" }).click();
  const d = page.getByRole("dialog", { name: "Armemos tu viaje" });
  await d.getByTestId("beta-scope-toggle").click();
  await d.getByTestId("beta-scope-toggle").click();
  for (const c of ["Orlando", "Nueva York"]) {
    await d.getByRole("combobox").fill(c);
    await d.getByRole("option", { name: new RegExp(`^${c}`) }).first().click();
  }
  await d.getByRole("spinbutton", { name: "Noches en Orlando" }).fill("8");
  await d.getByRole("spinbutton", { name: "Noches en Nueva York" }).fill("4");
  await d.getByRole("button", { name: "Siguiente" }).click();
  await d.getByLabel("Fecha de ida (primera noche)").fill("2027-07-08");
  await d.getByLabel("Flexibilidad de ida (días)").fill("1");
  await d.getByLabel("Viajeros").fill("5");
  await d.getByLabel("Presupuesto total (USD)").fill("21000");
  await d.getByRole("button", { name: "Siguiente" }).click();
  await d.getByLabel("Salir desde las").selectOption("6");
  await d.getByLabel("Llegar hasta las").selectOption("23");
  await d.getByRole("button", { name: "Optimizar itinerario" }).click();
  await expect(page.getByTestId("run-status")).toHaveText("done", { timeout: 60_000 });
  await expect(page.getByTestId("best-total")).toHaveText("USD 20,083.62");

  await page.getByTestId("arrive-by-0").selectOption("12");
  await page.getByTestId("arrive-by-0").selectOption("");
  for (const step of await page.locator("[data-testid^=step-]").all()) {
    await step.click();
    await page.waitForTimeout(600); // mapa, clima y lugares cargan en diferido
  }
  await expect(page.getByTestId("timeline")).toBeVisible();
  await page.getByTestId("share").click();
  const url = await page.getByTestId("share-url").getByRole("link").getAttribute("href");
  const guest = await browser.newPage();
  const guestProblems = watchConsole(guest);
  await guest.goto(url!);
  await expect(guest.getByTestId("shared-total")).toHaveText("USD 20,083.62");
  await guest.close();

  expect([...problems, ...guestProblems]).toEqual([]);
});
