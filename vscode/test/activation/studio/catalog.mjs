import { writeFileSync } from "node:fs";
import { join } from "node:path";

const file = "offline-catalog.yaml";

export function installCatalog(project) {
  writeFileSync(
    join(project, "packages", file),
    "ecovacs: {}\n" +
      "rest_command:\n" +
      "  porch_status:\n" +
      "    url: http://127.0.0.1/status\n" +
      "    method: \n",
  );
}

export async function checkCatalog(page) {
  const { keyboard } = page;
  const picker = page.locator(".quick-input-widget");
  await keyboard.press("ControlOrMeta+p");
  await picker
    .locator("input")
    .first()
    .fill("packages/" + file);
  await picker
    .locator(".monaco-list-row:visible")
    .filter({ hasText: file })
    .first()
    .click();

  const tab = page.locator(".tab.active:visible").filter({ hasText: file });
  const lines = page.locator(".monaco-editor .view-line:visible");
  await tab.waitFor();
  await lines.filter({ hasText: "ecovacs:" }).click();
  await keyboard.press("Home");
  await keyboard.press("ArrowRight");
  await page
    .locator(".monaco-editor .squiggly-error:visible")
    .first()
    .waitFor();
  await keyboard.press("ControlOrMeta+k");
  await keyboard.press("ControlOrMeta+i");
  await page
    .locator(".monaco-hover:visible")
    .filter({ hasText: "configuration.migrated" })
    .filter({ hasText: "2024.9" })
    .first()
    .waitFor();
  await keyboard.press("Escape");

  await keyboard.press("ControlOrMeta+.");
  await page
    .locator(".action-widget .monaco-list-row:visible")
    .filter({ hasText: "Remove obsolete ecovacs" })
    .first()
    .click();
  const preview = page.locator(".panel:visible");
  const removal = preview.locator(
    '[role="checkbox"][aria-checked=false]:visible',
  );
  await removal.last().waitFor();
  await tab.and(page.locator(":not(.dirty)")).waitFor();
  await removal.last().click();
  await preview.getByText("Apply", { exact: true }).first().click();
  await tab.and(page.locator(".dirty")).waitFor();
  await lines.filter({ hasText: "ecovacs:" }).waitFor({ state: "hidden" });
  await lines.filter({ hasText: "rest_command:" }).click();
  await keyboard.press("ControlOrMeta+z");
  await lines.filter({ hasText: "ecovacs:" }).waitFor();
  await tab.and(page.locator(":not(.dirty)")).waitFor();

  await lines.filter({ hasText: "method:" }).click();
  await keyboard.press("End");
  await keyboard.press("Control+Space");
  const methods = page
    .locator(".suggest-widget .monaco-list-row:visible")
    .filter({ hasText: "Home Assistant · method" });
  for (const name of ["delete", "get", "patch", "post", "put"])
    await methods
      .filter({ hasText: new RegExp("^" + name) })
      .first()
      .waitFor();
  await keyboard.press("Escape");
  await tab.and(page.locator(":not(.dirty)")).waitFor();
  await keyboard.press("ControlOrMeta+w");
  await tab.waitFor({ state: "hidden" });
  console.log(
    "Verified offline REST method suggestions and the Ecovacs YAML migration error",
  );
}
