import { expect, test } from "@playwright/test";

test("navigate, build a scenario, launch it and replay it in the twin", async ({ page }) => {
  // Navigation
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Scenario Laboratory" }).click();
  await expect(page.getByRole("heading", { name: "Scenario Laboratory" })).toBeVisible();

  // Scenario creation from a template, with client-side validation on the name
  await page.getByRole("button", { name: "New scenario" }).click();
  await page.getByRole("button", { name: /^Heatwave/ }).click();
  const name = page.getByLabel("Scenario name");
  await name.fill("ab");
  await expect(page.getByText("At least 3 characters.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Disruptions" }).last()).toBeDisabled();
  const scenarioName = `E2E heatwave ${Date.now()}`;
  await name.fill(scenarioName);
  await page.getByRole("button", { name: /Advanced: duration and random seed/ }).click();
  await page.getByLabel("Simulation duration (hours)").fill("24");
  await page.getByRole("button", { name: "Disruptions" }).last().click();
  await page.getByRole("button", { name: "Review" }).last().click();

  // Save, validate and launch
  await page.getByRole("button", { name: "Validate, save and launch" }).click();
  await expect(page.getByRole("status").filter({ hasText: `Saved "${scenarioName}"` })).toBeVisible();
  await page.getByRole("button", { name: "Run simulation" }).click();
  await expect(page.getByText(/Completed with Independent baseline/)).toBeVisible({ timeout: 150_000 });

  // Replay in the Digital Twin
  await page.getByRole("link", { name: "Open in Digital Twin" }).click();
  await expect(page.getByRole("heading", { name: "Digital Twin" })).toBeVisible();
  const opt = await page.locator("option", { hasText: scenarioName }).first().getAttribute("value");
  await page.getByLabel("Run shown").selectOption(opt!);
  // the street map loads with every hospital and depot placed on it
  await expect(page.locator(".maplibregl-canvas")).toBeVisible();
  await expect(page.locator(".tw-hospital")).toHaveCount(8);
  await expect(page.locator(".tw-depot")).toHaveCount(2);
  await page.getByRole("button", { name: "Forward one hour" }).click();
  await page.getByRole("button", { name: "Forward one hour" }).click();
  await expect(page.getByText("T+02:00").first()).toBeVisible();

  // Search selects an entity and opens its details
  await page.getByLabel("Find an entity on the map").fill("A01");
  await page.getByLabel("Find an entity on the map").press("Enter");
  await expect(page.getByRole("heading", { name: "Ambulance A01" })).toBeVisible();
});

test("an unreachable backend shows an error state, not a blank page", async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/scenarios");
  await expect(page.getByText(/Cannot reach the TWINCARE backend/).first()).toBeVisible();
});
