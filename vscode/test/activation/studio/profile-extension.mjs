import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Install once in the disposable user profile, outside the app's built-ins.
export function installProfileExtension(extensions) {
  const folder = join(extensions, "spook-test.profile-marker-1.0.0");
  const command = "spookTest.showMarker";
  const title = "Show Studio Profile Marker";
  mkdirSync(folder);
  writeFileSync(
    join(folder, "package.json"),
    JSON.stringify({
      publisher: "spook-test",
      name: "profile-marker",
      version: "1.0.0",
      engines: { vscode: "^1.100.0" },
      main: "./extension.cjs",
      contributes: {
        commands: [{ command, title }],
        configuration: {
          properties: { "spookTest.marker": { type: "string", default: "" } },
        },
      },
    }),
  );
  writeFileSync(
    join(folder, "extension.cjs"),
    `const { commands, window, workspace, version } = require("vscode");
exports.activate = (context) => {
  context.subscriptions.push(commands.registerCommand("${command}", () => {
    const marker = workspace.getConfiguration("spookTest").get("marker");
    return window.showQuickPick([(marker || "Missing profile setting") + " · " + version]);
  }));
};
`,
  );

  return async function check(page, workbench, host) {
    await (await workbench.frameElement()).focus();
    const picker = workbench.locator(".quick-input-widget");
    const rows = picker.locator(".monaco-list-row:visible");
    await page.keyboard.press("F1");
    await picker
      .locator("input")
      .first()
      .fill(">" + title);
    await rows.filter({ hasText: title }).first().click();
    await rows
      .getByText("Keep my settings · " + host, { exact: true })
      .waitFor();
    await page.keyboard.press("Escape");
    await picker.waitFor({ state: "hidden" });
  };
}
