import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { server } from "./server.mjs";

const placeholder = "Typ de naam van een opdracht om uit te voeren.";

// code-server resolves the locale through the profile's installed language
// packs. A browser locale alone falls back to English without a matching pack.
export async function checkTranslated({ preferences, ...options }) {
  const profile = mkdtempSync(join(options.root, "nl-"));
  function write(file, value) {
    writeFileSync(join(profile, file), JSON.stringify(value), { flag: "wx" });
  }
  try {
    mkdirSync(join(profile, "User"));
    write("User/settings.json", preferences);
    write("User/argv.json", { locale: "nl" });
    // Translate one workbench message locally. Home Assistant supplies the
    // domain title over the real frontend/get_translations connection.
    write("nl.json", {
      contents: {
        "vs/workbench/contrib/quickaccess/browser/quickAccess.contribution": {
          commandsQuickAccessPlaceholder: placeholder,
        },
      },
    });
    write("languagepacks.json", {
      nl: {
        hash: "spook-studio-test",
        label: "Nederlands",
        extensions: [
          { extensionIdentifier: { id: "spook-test.dutch" }, version: "1.0.0" },
        ],
        translations: { vscode: join(profile, "nl.json") },
      },
    });
    await server({ ...options, profile, check: checkDutchEntity });
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

async function checkDutchEntity(page) {
  const { keyboard } = page;
  const picker = page.locator(".quick-input-widget");
  const input = picker.locator("input").first();
  const rows = picker.locator(".monaco-list-row:visible");
  await page
    .locator(".statusbar-item:visible")
    .filter({ hasText: "Test Home" })
    .first()
    .waitFor();
  await keyboard.press("F1");
  await picker.getByPlaceholder(placeholder, { exact: true }).waitFor();
  await input.fill(">Spook: Entiteit zoeken…");
  await rows.filter({ hasText: "Entiteit zoeken…" }).first().waitFor();
  await keyboard.press("Enter");
  await picker
    .getByText("Entiteit zoeken · Test Home", { exact: true })
    .waitFor();

  const id = "automation.browser_smoke";
  const domain = "Automatisering";
  const result = rows.filter({ hasText: id }).filter({ hasText: domain });
  await input.fill(domain);
  await result.waitFor();
  await input.fill(id);
  // The domain search can already have this row focused. Wait for the
  // literal ID search to replace the other results before accepting.
  await rows.nth(1).waitFor({ state: "hidden" });
  await result.and(picker.locator(".monaco-list-row.focused")).waitFor();
  await keyboard.press("Enter");
  await rows
    .filter({ hasText: "Entiteit-ID kopiëren" })
    .filter({ hasText: id })
    .waitFor();
  await keyboard.press("Escape");
  await picker.waitFor({ state: "hidden" });
  console.log(
    "Verified Dutch Studio labels and literal entity IDs by keyboard",
  );
}
