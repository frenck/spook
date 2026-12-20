import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const file = "offline-catalog.yaml";

export function installCatalog(project) {
  writeFileSync(
    join(project, "packages", file),
    "ecovacs: {}\n" +
      "rest_command:\n" +
      "  porch_status:\n" +
      "    urlx: http://127.0.0.1/status\n" +
      "    method: 'put' # keep\n",
  );
}

async function openCatalog(page, expected) {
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
    .filter({ hasText: expected })
    .locator("a")
    .filter({ hasText: "Home Assistant 2024.9 release notes" })
    .first()
    .waitFor();
  await keyboard.press("Escape");

  return { tab, lines, keyboard };
}

export async function checkLinkedCatalog(page, journal) {
  const marker = journal + ".imports";
  writeFileSync(marker, "", { flag: "wx" });
  try {
    const { tab, keyboard } = await openCatalog(page, "Linked Home Assistant");
    await keyboard.press("ControlOrMeta+w");
    await tab.waitFor({ state: "hidden" });
    for (let i = 0; i < 100; i++) {
      if (readFileSync(marker, "utf8") === "+-") {
        console.log("Released the import observer after closing linked YAML");
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(
      "Expected one import subscription and unsubscribe, saw " +
        readFileSync(marker, "utf8"),
    );
  } finally {
    rmSync(marker, { force: true });
  }
}

export async function checkCatalog(page) {
  const { tab, lines, keyboard } = await openCatalog(page, "Offline catalog");
  // Hover before the removal below, because the key is gone once it is applied.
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
  for (let i = 0; i < "put' # keep".length; i++)
    await keyboard.press("ArrowLeft");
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

  await keyboard.press("ArrowRight");
  await keyboard.press("Control+Space");
  await methods.filter({ hasText: /^post/ }).first().dblclick();
  await lines.filter({ hasText: "method: 'post' # keep" }).waitFor();
  await keyboard.press("ControlOrMeta+z");
  await lines.filter({ hasText: "method: 'put' # keep" }).waitFor();
  await tab.and(page.locator(":not(.dirty)")).waitFor();

  const typo = lines.filter({ hasText: "urlx: http://127.0.0.1/status" });
  const corrected = lines.filter({ hasText: "url: http://127.0.0.1/status" });
  await page
    .locator(".monaco-editor .squiggly-warning:visible")
    .first()
    .waitFor();
  const fixes = page.locator(".action-widget .monaco-list-row:visible");
  for (const review of [false, true]) {
    await typo.click();
    await keyboard.press("Home");
    await keyboard.press("ArrowRight");
    await keyboard.press("ControlOrMeta+.");
    const choice = fixes.filter({
      hasText: review ? "Review “urlx” → “url”…" : "Change “urlx” to “url”",
    });
    await choice.waitFor();
    for (
      let i = await fixes.count();
      i > 0 && !(await choice.and(page.locator(".focused")).count());
      i--
    )
      await keyboard.press("ArrowDown");
    await choice.and(page.locator(".focused")).waitFor();
    await keyboard.press("Enter");
    if (review) {
      await removal.last().waitFor();
      await tab.and(page.locator(":not(.dirty)")).waitFor();
      const tree = preview.getByRole("tree", { name: "Bulk Edit" });
      await tree.and(page.locator(":focus")).waitFor();
      await keyboard.press("Home");
      await tree
        .locator(".monaco-list-row.focused")
        .filter({ hasText: file })
        .waitFor();
      await keyboard.press("Space");
      await tree
        .locator('[role="checkbox"][aria-checked=true]:visible')
        .first()
        .waitFor();
      await keyboard.press("Tab");
      await preview
        .getByRole("button", { name: "Apply", exact: true })
        .and(page.locator(":focus"))
        .waitFor();
      await keyboard.press("Enter");
    }
    await corrected.click();
    await tab.and(page.locator(".dirty")).waitFor();
    await keyboard.press("ControlOrMeta+z");
    await typo.waitFor();
    await tab.and(page.locator(":not(.dirty)")).waitFor();
    await page
      .locator(".monaco-editor .squiggly-warning:visible")
      .first()
      .waitFor();
  }
  await keyboard.press("ControlOrMeta+End");
  await keyboard.insertText("\nhttp:\n  server_port: 65536");
  await keyboard.press("ArrowLeft");
  await page
    .locator(".monaco-editor .squiggly-warning:visible")
    .nth(1)
    .waitFor();
  await keyboard.press("ControlOrMeta+k");
  await keyboard.press("ControlOrMeta+i");
  await page
    .locator(".monaco-hover:visible")
    .filter({ hasText: "must be a port number between 1 and 65535" })
    .first()
    .waitFor();
  await keyboard.press("Escape");
  await keyboard.press("ControlOrMeta+z");
  await tab.and(page.locator(":not(.dirty)")).waitFor();
  await keyboard.press("ControlOrMeta+w");
  await tab.waitFor({ state: "hidden" });
  console.log(
    "Verified offline REST suggestions, keyboard review and undo, HTTP port validation and the Ecovacs YAML migration error",
  );
}
