import { expect, test } from "@playwright/test";
for (const path of ["/dashboard", "/mission", "/digital-twin", "/scenarios", "/optimisation", "/experiments", "/reports", "/settings", "/docs"]) {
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
  await page.getByRole("dialog", { name: "Navigation" }).getByRole("link", { name: "Live City Map" }).click();
  await expect(page.getByRole("heading", { name: "Live City Map" })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Navigation" })).toHaveCount(0);
});
test("evidence pages open from the Evidence menu", async ({ page }) => {
  await page.goto("/dashboard");
  const nav = page.getByRole("navigation", { name: "Primary" });
  await expect(nav.getByRole("link", { name: "Compare Plans" })).toHaveCount(0);
  await nav.getByRole("button", { name: "Results" }).click();
  await page.getByRole("link", { name: /Reports/ }).click();
  await expect(page).toHaveURL(/\/reports$/);
});
