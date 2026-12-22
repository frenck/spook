import { expect } from "playwright/test";
import { undoTo } from "./undo.mjs";

// What Spook writes for you while you type, paste or refactor. The cursor has
// to end up where a person goes on, and undo has to bring everything back.
export async function checkSmartYaml(page) {
  const { keyboard } = page;
  const lines = page.locator(".monaco-editor .view-line:visible");
  const suggestions = page.locator(".suggest-widget .monaco-list-row:visible");
  const clean = page
    .locator(".tab.active:not(.dirty):visible")
    .filter({ hasText: "browser_smoke.yaml" });
  const original = lines.filter({ hasText: "description: Studio update" });

  // A paste keeps its columns, where inserted text gets indented again.
  const paste = (text) =>
    page.evaluate((value) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", value);
      document.activeElement.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData,
          bubbles: true,
          cancelable: true,
        }),
      );
    }, text);
  const start = async (text) => {
    await clean.waitFor();
    await original.click();
    await keyboard.press("ControlOrMeta+a");
    await paste(text);
    // Let VS Code tokenize it, like it has for a person who types.
    await page.waitForTimeout(500);
  };
  const reads = (text) =>
    expect
      .poll(async () => {
        const rows = await lines.evaluateAll((all) =>
          all
            .map((line) => ({
              top: line.getBoundingClientRect().top,
              text: line.textContent.replaceAll(" ", " ").trimEnd(),
            }))
            .sort((a, b) => a.top - b.top),
        );
        return rows
          .map((row) => row.text)
          .join("\n")
          .trimEnd();
      })
      .toBe(text);
  const finish = async () => {
    await keyboard.press("Escape");
    await undoTo(page, original);
    await clean.waitFor();
  };

  const trigger = "alias: Smart\ntriggers:\n  - trigger: state\n    ";
  for (const delay of [100, 0]) {
    await start(trigger);
    await keyboard.type("to: home, on", { delay });
    await reads(trigger + "to:\n      - home\n      - on");
    await keyboard.press("Escape");
    await keyboard.press("Enter");
    await reads(trigger + 'to:\n      - home\n      - "on"');
    await finish();
  }

  await start(trigger);
  await keyboard.type("for: 5m", { delay: 50 });
  await keyboard.press("Escape");
  await keyboard.press("Enter");
  await reads(trigger + 'for: "00:05:00"');
  // The cursor stays on the new line.
  await keyboard.type("id: x");
  await reads(trigger + 'for: "00:05:00"\n    id: x');
  await finish();

  const actions = "alias: Smart\nactions:\n  ";
  await start(actions);
  await keyboard.type("- hallway turn on", { delay: 80 });
  await suggestions.filter({ hasText: "light.hallway" }).first().click();
  await reads(
    actions +
      "- action: light.turn_on\n    target:\n      entity_id: light.hallway",
  );
  await finish();

  await start(actions + "- delay: 1\n  - delay: 2");
  await keyboard.press("Shift+ArrowUp");
  await keyboard.press("Shift+Home");
  await keyboard.press("ControlOrMeta+.");
  await page
    .locator(".action-widget .monaco-list-row:visible")
    .filter({ hasText: "Wrap in if / then" })
    .click();
  await reads(
    actions + "- if:\n      -\n    then:\n      - delay: 1\n      - delay: 2",
  );
  await suggestions.first().waitFor();
  await keyboard.type("condition: x");
  await lines.filter({ hasText: /^\s*-\scondition:\sx$/ }).waitFor();
  await finish();

  await start(actions);
  await paste(
    "- service: light.turn_on\n      target:\n        entity_id: light.hallway",
  );
  const pasted =
    actions +
    "- action: light.turn_on\n    target:\n      entity_id: light.hallway";
  await reads(pasted);
  // And you can go on right behind it.
  await keyboard.press("Escape");
  await keyboard.type("way");
  await reads(pasted + "way");
  await finish();
  console.log(
    "Typed, pasted and wrapped YAML that Spook completed, and undid it",
  );
}
