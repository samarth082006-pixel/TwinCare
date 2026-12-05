import { expect, test } from "@playwright/test";
for (const path of ["/dashboard", "/mission", "/digital-twin", "/scenarios", "/optimisation", "/experiments", "/reports", "/settings", "/docs", "/network", "/monitor", "/monitor/forecast", "/monitor/exposure", "/prepare", "/ai", "/history", "/system/data-sources", "/system/ai-activity"]) {
  test(`no console errors on ${path}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    await page.goto(path);
    await page.waitForTimeout(3500);
    expect(errors).toEqual([]);
  });
}
for (const old of ["/agents", "/adversarial-arena"]) {
  test(`${old} now leads to the Emergency Scenarios`, async ({ page }) => {
    await page.goto(old);
    await expect(page).toHaveURL(/\/scenarios$/);
  });
}
test("mobile navigation drawer", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/dashboard");
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.getByRole("dialog", { name: "Navigation" }).getByRole("link", { name: "Live Situation" }).click();
  await expect(page.getByRole("heading", { name: "Live Situation" })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Navigation" })).toHaveCount(0);
});
test("grouped navigation opens a page from its group", async ({ page }) => {
  await page.goto("/dashboard");
  const nav = page.getByRole("navigation", { name: "Primary" });
  for (const g of ["Overview", "Monitor", "Prepare", "Respond", "Analyse", "System"]) await expect(nav.getByRole("button", { name: g })).toBeVisible();
  await nav.getByRole("button", { name: "Analyse" }).click();
  await page.getByRole("link", { name: /^Intelligence Reports/ }).click();
  await expect(page).toHaveURL(/\/reports$/);
});
test("simple and advanced view switch is remembered", async ({ page }) => {
  await page.goto("/system/data-sources");
  await page.getByRole("radio", { name: "Advanced" }).first().click();
  await page.reload();
  await expect(page.getByRole("radio", { name: "Advanced" }).first()).toHaveAttribute("aria-checked", "true");
});
test("a simulated disruption becomes a plan that waits for approval", async ({ page, request }) => {
  const api = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
  const t = await (await request.post(`${api}/api/intelligence/simulated-threats`, { data: { subtype: "power_outage", targets: ["H01"], severity: 0.5, starts_in_hours: 0, duration_hours: 6, note: "e2e" } })).json();
  try {
    await page.goto(`/prepare?threat=${encodeURIComponent(t.id)}`);
    await expect(page.getByRole("heading", { name: "Preparedness Planner" })).toBeVisible();
    await expect(page.getByRole("button", { name: /Simulated power outage|Power outage/ }).first()).toHaveAttribute("aria-pressed", "true");
    for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "See recommended actions" }).click();
    await expect(page.getByRole("heading", { name: "Recommended actions" })).toBeVisible();
    await page.getByRole("button", { name: "Continue to approval" }).click();
    await expect(page.getByRole("button", { name: "Approve and run simulation" })).toBeEnabled();
    await page.getByRole("button", { name: "Reject" }).click();
  } finally {
    await request.delete(`${api}/api/intelligence/simulated-threats/${encodeURIComponent(t.id)}`);
  }
});
