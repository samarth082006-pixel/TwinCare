import { expect, test } from "@playwright/test";

const apiBase = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
// Names of scenarios this run created; each is deleted with everything made from it, so tests
// never leave data behind (including when they run against the live site).
const created: string[] = [];
test.afterEach(async ({ request }) => {
  if (!created.length) return;
  const list: { id: string; name: string }[] = await (await request.get(`${apiBase}/api/scenarios?limit=500`)).json();
  for (const sc of list.filter((x) => created.includes(x.name))) {
    for (let i = 0; i < 30; i++) {
      const r = await request.delete(`${apiBase}/api/scenarios/${sc.id}?include_runs=true`);
      if (r.status() !== 409) break; // 409: a run is still finishing
      await new Promise((res) => setTimeout(res, 5000));
    }
  }
  created.length = 0;
});

test("navigate, build a scenario, launch it and replay it in the twin", async ({ page }) => {
  // Navigation
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Command Centre" })).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Primary" });
  await nav.getByRole("button", { name: "Prepare" }).click();
  await page.getByRole("link", { name: /^Emergency Scenarios/ }).click();
  await expect(page.getByRole("heading", { name: "Emergency Scenarios" })).toBeVisible();

  // Scenario creation from a template, with client-side validation on the name
  await page.getByRole("button", { name: "New scenario" }).click();
  await page.getByRole("button", { name: /^Heatwave/ }).click();
  const name = page.getByLabel("Scenario name");
  await name.fill("ab");
  await expect(page.getByText("At least 3 characters.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Disruptions" }).last()).toBeDisabled();
  const scenarioName = `E2E heatwave ${Date.now()}`;
  created.push(scenarioName);
  await name.fill(scenarioName);
  await page.getByRole("button", { name: /Length of the run/ }).click();
  await page.getByLabel("Simulated hours").fill("24");
  await page.getByRole("button", { name: "Disruptions" }).last().click();
  await page.getByRole("button", { name: "Review" }).last().click();

  // Save and run
  await page.getByRole("button", { name: "Save and run" }).click();
  await expect(page.getByRole("status").filter({ hasText: `Saved "${scenarioName}"` })).toBeVisible();
  await page.getByRole("button", { name: "Start the run" }).click();
  await expect(page.getByText(/Finished \(Independent baseline\)/)).toBeVisible({ timeout: 150_000 });

  // Replay in Live Situation
  await page.getByRole("link", { name: "Open in Live Situation" }).click();
  await expect(page.getByRole("heading", { name: "Live Situation" })).toBeVisible();
  const opt = await page.locator("option", { hasText: scenarioName }).first().getAttribute("value");
  await page.getByLabel("Run shown").selectOption(opt!);
  // the street map loads with every hospital and depot placed on it
  await expect(page.locator(".maplibregl-canvas")).toBeVisible();
  await expect(page.locator(".tw-hospital")).toHaveCount(8);
  await expect(page.locator(".tw-depot")).toHaveCount(2);
  // The run opens live and already moving; pausing and rewinding leaves live mode
  await expect(page.getByText("Live", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("radio", { name: "Live", exact: true })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByText(/ambulances out/)).toBeVisible();
  await page.getByRole("button", { name: "Pause" }).click();
  await page.getByRole("slider", { name: "Simulated time" }).press("Home");
  await page.getByRole("button", { name: "Forward one hour" }).click();
  await page.getByRole("button", { name: "Forward one hour" }).click();
  await expect(page.getByText("T+02:00").first()).toBeVisible();
  await expect(page.getByRole("radio", { name: "Live", exact: true })).toHaveAttribute("aria-checked", "false");
  await page.getByRole("radio", { name: "Live", exact: true }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();

  // Search selects an entity and opens its details
  await page.getByLabel("Find an entity on the map").fill("A01");
  await page.getByLabel("Find an entity on the map").press("Enter");
  await expect(page.getByRole("heading", { name: "Ambulance A01" })).toBeVisible();
});

test("red team finds problems, blue team fixes are chosen and tested", async ({ page, request }) => {
  test.setTimeout(400_000);
  const apiUrl = apiBase;
  const meta = await (await request.get(`${apiUrl}/api/scenarios/templates`)).json();
  const tpl = meta.templates.find((t: { key: string }) => t.key === "compound");
  const name = `E2E exercise ${Date.now()}`;
  created.push(name);
  expect((await request.post(`${apiUrl}/api/scenarios`, { data: { name, disruption_events: tpl.disruption_events, simulation_duration: 48 } })).ok()).toBeTruthy();

  await page.goto("/scenarios");
  await page.getByRole("row", { name: new RegExp(name) }).getByRole("button", { name: "Red / Blue exercise" }).click();
  await expect(page).toHaveURL(/\/mission\?exercise=/);
  // The night replays first; skip to the Red Team once the run is recorded
  await expect(page.getByRole("button", { name: "See what the Red Team found" })).toBeVisible({ timeout: 150_000 });
  await page.getByRole("button", { name: "See what the Red Team found" }).click();
  await expect(page.getByRole("heading", { name: /The Red Team found \d+ problems/ })).toBeVisible();
  await page.getByRole("button", { name: "Bring in the Blue Team" }).click();
  await expect(page.getByRole("heading", { name: /The Blue Team has \d+ fix/ })).toBeVisible();

  // Keep only the first Blue Team fix
  const fixes = page.getByRole("checkbox");
  const n = await fixes.count();
  expect(n).toBeGreaterThan(0);
  for (let i = 1; i < n; i++) await fixes.nth(i).click();
  await page.getByRole("button", { name: "Test 1 fix" }).click();

  await expect(page.getByRole("heading", { name: /(Better|Worse|No change)|on \d+ of 6 fronts/ })).toBeVisible({ timeout: 180_000 });
  for (const front of ["Patients", "Hospitals", "Ambulances", "Supplies", "Fairness", "Knock-on failures"]) await expect(page.getByText(front, { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Same night, same random events, 1 Blue Team fix")).toBeVisible();
  await expect(page.getByText(/Problems solved/)).toBeVisible();
});

test("a sleeping server shows a waking state, then an error, not a blank page", async ({ page }) => {
  test.setTimeout(150_000);
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/scenarios");
  await expect(page.getByText(/Starting the server/).first()).toBeVisible();
  await expect(page.getByText(/Cannot reach the TWINCARE server/).first()).toBeVisible({ timeout: 120_000 });
});
