import { expect, test } from "@playwright/test";

test("runs the seeded user flow end to end", async ({ page }) => {
  const email = `demo-e2e-${Date.now()}@example.com`;
  const password = "Password123!";

  await page.goto("/");
  await expect(page.getByText("Choose one league to load upcoming matches")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Demo Sandbox", exact: true }).click();
  await expect(page.getByTestId("match-card-demo-local:premier-league-arsenal-liverpool")).toBeVisible({
    timeout: 15_000
  });

  await page.getByRole("link", { name: "Create account" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("banner").getByText(email)).toBeVisible();

  await page.reload();
  await expect(page.getByRole("banner").getByText(email)).toBeVisible();

  await page.getByRole("button", { name: "Logout" }).click();
  await expect(page.getByRole("link", { name: "Login" })).toBeVisible();

  await page.getByRole("link", { name: "Login" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page.getByRole("banner").getByText(email)).toBeVisible();
  await page.goto("/admin");
  await expect(page.getByText("Admin access required")).toBeVisible();
  await page.goto("/");
  await page.getByRole("button", { name: "Demo Sandbox", exact: true }).click();

  await page
    .getByTestId("match-card-demo-local:premier-league-arsenal-liverpool")
    .getByRole("link", { name: "Match detail" })
    .click();

  await expect(page).toHaveURL(/\/matches\//);
  await expect(page.getByRole("heading", { name: "Arsenal", level: 1 })).toBeVisible();

  await page.getByRole("button", { name: "Analyze This Match" }).click();
  await expect(page).toHaveURL(/\/analysis\//);
  await expect(page.getByText("Coverage Snapshot")).toBeVisible({ timeout: 90_000 });

  await page.goto("/matches/api-football%3A999999999");
  await expect(page.getByText("API_FOOTBALL_KEY")).toBeVisible();
});

test("runs the seeded admin flow", async ({ page }) => {
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/login\?redirect=/, { timeout: 15_000 });

  await page.getByRole("button", { name: "Fill Admin Login" }).click();
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole("heading", { name: /Manage the local demo stack/i })).toBeVisible();

  const targetRow = page.getByTestId("scrape-target-bet365");
  await expect(targetRow).toContainText("Enabled");
  await targetRow.getByTestId("toggle-target-bet365").click();
  await expect(targetRow).toContainText("Disabled");
  await targetRow.getByTestId("toggle-target-bet365").click();
  await expect(targetRow).toContainText("Enabled");

  await expect(page.getByText("Local System Status")).toBeVisible();
  await expect(page.getByText("PostgreSQL")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Analysis Queue")).toBeVisible({ timeout: 15_000 });
});
