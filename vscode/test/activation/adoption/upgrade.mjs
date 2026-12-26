import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { install } from "../studio/install.mjs";
import { linkFolder } from "../studio/live.mjs";
import { server } from "../studio/server.mjs";
import { assistant, availablePort } from "../web/home/assistant.mjs";
import { checkIntegration } from "./actions.mjs";
import { installIntegration } from "./integration.mjs";
import { checkMixed, checkSecretLogs, installMixed } from "./mixed.mjs";
import { stageRollbackDraft } from "./rollback.mjs";
import { checkDraftPair, installDraftPair } from "./two-drafts.mjs";

// Exercise an actual workspace link made by the older extension. A second
// home keeps this profile independent of the action removal in the fresh run.
export async function checkUpgrade({
  browser,
  directory,
  root,
  previous,
  preferences,
}) {
  const profile = join(root, "profile");
  const extensions = join(root, "extensions");
  const folder = join(root, "config");
  const settings = join(profile, "User/settings.json");
  mkdirSync(join(profile, "User"), { recursive: true });
  mkdirSync(join(folder, "scripts"), { recursive: true });
  writeFileSync(settings, JSON.stringify(preferences));
  writeFileSync(
    join(folder, "configuration.yaml"),
    "homeassistant:\n  name: Test Home\n  elevation: 0\nscript: !include_dir_named scripts\n",
  );
  writeFileSync(
    join(folder, "scripts/prism.yaml"),
    "sequence:\n  - action: prism.pulse\n    data:\n      pattern: \n",
  );
  installMixed(folder);
  const context = await browser.newContext();
  const port = await availablePort();
  const home = await assistant(root, (config) => {
    installIntegration(config);
    installDraftPair(config);
  });
  async function launch(vsix, check) {
    const installed = install(
      join(directory, "bin/code-server"),
      profile,
      extensions,
      vsix,
    );
    await server({
      directory,
      root,
      profile,
      extensions,
      folder,
      browser: context,
      port,
      home,
      installed,
      journal: join(root, "journal"),
      async check(page) {
        await page
          .locator(".statusbar-item:visible")
          .filter({ hasText: "Test Home" })
          .first()
          .waitFor();
        await check(page);
      },
    });
    assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")), preferences);
    return installed;
  }
  try {
    const older = await launch(previous, async (page) => {
      await linkFolder(page);
      await checkIntegration(page, home, { remove: false });
    });
    console.log("Linked the mixed workspace with Spook", older);
    let checkRollback;
    const current = await launch("dist/spook.vsix", async (page) => {
      await checkIntegration(page, home);
      await checkMixed(page, folder, home);
      await checkDraftPair(page, home);
      checkRollback = await stageRollbackDraft(page, home);
    });
    assert.notEqual(current, older);
    checkSecretLogs(profile, home.token);
    console.log(
      "Reused the workspace link and verified all three adoption workflows after upgrading to",
      current,
    );
    const restored = await launch(previous, checkRollback);
    assert.equal(restored, older);
    console.log(
      "Recovered the newer local draft and preserved settings after rolling back to",
      restored,
    );
  } finally {
    await context.close();
    await home.close();
  }
}
