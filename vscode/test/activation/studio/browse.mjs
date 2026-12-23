import { runCommand } from "../palette.mjs";

export async function checkStudioSignIn(page, workbench = page) {
  const picker = workbench.locator(".quick-input-widget");
  const input = picker.locator("input").first();
  const rows = picker.locator(".monaco-list-row:visible");
  // An address without a home behind it stops before any sign-in. The following
  // checks must still use the original Supervisor connection.
  await runCommand(page, "Spook: Connect to Home Assistant", { workbench });
  await picker.filter({ hasText: "Enter Home Assistant URL" }).waitFor();
  await input.fill("https://example.invalid/");
  await rows.first().filter({ hasText: "Enter Home Assistant URL" }).waitFor();
  await page.keyboard.press("Enter");
  const notice = workbench
    .locator(".notification-list-item:visible")
    .filter({ hasText: "No answer from example.invalid" });
  await notice.getByRole("button", { name: "Try Again" }).waitFor();
  await notice.getByRole("button", { name: "Change Address…" }).waitFor();
  await runCommand(page, "Notifications: Clear All Notifications", {
    workbench,
  });
  await notice.waitFor({ state: "hidden" });
  await picker.waitFor({ state: "hidden" });
}

export async function checkDetails(page) {
  await runCommand(page, "Spook: Connection Details");
  const content = page
    .frameLocator("iframe.webview:visible")
    .frameLocator("iframe#active-frame");
  await content
    .getByRole("heading", { name: "Test Home", exact: true })
    .waitFor();
  await content.getByText("Studio Code Server", { exact: true }).waitFor();
  await content
    .locator("dl div")
    .filter({
      hasText: /Home data\s*\d+ requests? · median \d+ ms · p95 \d+ ms/,
    })
    .first()
    .waitFor();
  await content.getByRole("button", { name: "Test Connection" }).press("Enter");
  await content.getByRole("button", { name: "Test Connection" }).waitFor();
  await content.getByText(/Connected · \d+ ms/).waitFor();
  await page
    .locator(".tab.active")
    .filter({ hasText: "Connection Details" })
    .click();
  await page.keyboard.press("ControlOrMeta+w");
  await page
    .locator(".tab")
    .filter({ hasText: "Connection Details" })
    .waitFor({ state: "hidden" });
  console.log(
    "Inspected request latency and retested the connection in the details tab",
  );
}
