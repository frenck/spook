import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { openFile } from "../palette.mjs";
import { chooseFix, reviewFix } from "../review.mjs";

const file = "offline-catalog.yaml";

export function installCatalog(project) {
  writeFileSync(
    join(project, "packages", file),
    "ecovacs: {}\n" +
      "rest_command:\n" +
      "  porch_status:\n" +
      "    urlx: http://127.0.0.1/status\n" +
      "    method: 'put' # keep\n" +
      "http:\n  server_port: 65536\n",
  );
}

async function openCatalog(page, expected) {
  const { keyboard } = page;
  await openFile(page, file, { path: "packages/" + file });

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

  // The hover shows what is known when it opens. On a slow machine the problem
  // can be there before the link, and an open hover does not ask again.
  const link = page
    .locator(".monaco-hover:visible")
    .filter({ hasText: "configuration.migrated" })
    .filter({ hasText: "2024.9" })
    .filter({ hasText: expected })
    .locator("a")
    .filter({ hasText: "Home Assistant 2024.9 release notes" })
    .first();
  for (let attempt = 0; attempt < 5; attempt++) {
    await keyboard.press("ControlOrMeta+k");
    await keyboard.press("ControlOrMeta+i");
    const found = await link.waitFor({ timeout: 5000 }).then(
      () => true,
      () => false,
    );
    if (found) break;
    await keyboard.press("Escape");
  }
  await link.waitFor();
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
  await chooseFix(page, "Remove obsolete ecovacs");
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
    .nth(1)
    .waitFor();
  for (const review of [false, true]) {
    await typo.click();
    await keyboard.press("End");
    for (const _ of "rlx: http://127.0.0.1/status")
      await keyboard.press("ArrowLeft");
    await page
      .locator(".statusbar-item:visible")
      .filter({ hasText: /Ln 4, Col 6\b/ })
      .first()
      .waitFor();
    if (review) {
      await reviewFix(page, "Review “urlx” → “url”…", async () => {
        await tab.and(page.locator(":not(.dirty)")).waitFor();
        await preview
          .getByRole("tree", { name: "Bulk Edit" })
          .locator(".monaco-list-row:visible")
          .filter({ hasText: file })
          .first()
          .waitFor();
      });
    } else await chooseFix(page, "Change “urlx” to “url”");
    await corrected.click();
    await tab.and(page.locator(".dirty")).waitFor();
    await keyboard.press("ControlOrMeta+z");
    await typo.waitFor();
    await tab.and(page.locator(":not(.dirty)")).waitFor();
    await page
      .locator(".monaco-editor .squiggly-warning:visible")
      .nth(1)
      .waitFor();
  }
  await lines.filter({ hasText: "server_port: 65536" }).click();
  await keyboard.press("End");
  await keyboard.press("ArrowLeft");
  await keyboard.press("ControlOrMeta+k");
  await keyboard.press("ControlOrMeta+i");
  await page
    .locator(".monaco-hover:visible")
    .filter({ hasText: "must be a port number between 1 and 65535" })
    .first()
    .waitFor();
  await keyboard.press("Escape");
  await keyboard.press("ControlOrMeta+w");
  await tab.waitFor({ state: "hidden" });
  console.log(
    "Verified offline REST suggestions, keyboard review and undo, HTTP port validation and the Ecovacs YAML migration error",
  );
}
