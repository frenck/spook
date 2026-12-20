import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function installSentences(project) {
  const language = join(project, "custom_sentences", "en");
  mkdirSync(join(language, "shared"), { recursive: true });
  writeFileSync(
    join(language, "shared", "light-words.yaml"),
    `language: en
lists:
  hallway_lights:
    values:
      - stair lights
      - entry lights
expansion_rules:
  switch_on: "(turn on|switch on)"
`,
  );
  writeFileSync(
    join(language, "hall-phrases.yaml"),
    `language: en
intents:
  HallLighting:
    data:
      - sentences:
          - "<switch_on> {hal}"
`,
  );
}

export async function checkSentences(page) {
  const picker = page.locator(".quick-input-widget");
  const lines = page.locator(".monaco-editor .view-line:visible");
  const phrase = (name) =>
    lines.filter({ hasText: `- "<switch_on> {${name}}"` }).first();
  await page.keyboard.press("ControlOrMeta+p");
  await picker.locator("input").first().fill("hall-phrases.yaml");
  await picker
    .locator(".monaco-list-row:visible")
    .filter({ hasText: "hall-phrases.yaml" })
    .first()
    .click();
  await phrase("hal").click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  const option = page
    .locator(".suggest-widget .monaco-list-row:visible")
    .filter({ hasText: "hallway_lights" })
    .first();
  // Opening the file can race the initial language folder scan.
  for (let attempt = 0; ; attempt++) {
    await page.keyboard.press("Control+Space");
    try {
      await option.waitFor({ timeout: 1000 });
      break;
    } catch (error) {
      if (attempt === 5 || error.name !== "TimeoutError") throw error;
      await page.keyboard.press("Escape");
    }
  }
  await option.click();
  await phrase("hallway_lights").waitFor();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("F12");
  await page
    .locator(".tab.active")
    .filter({ hasText: "light-words.yaml" })
    .waitFor();
  await lines.filter({ hasText: "hallway_lights:" }).first().waitFor();
  await page.keyboard.press("ControlOrMeta+w");
  await phrase("hallway_lights").click();
  await page.keyboard.press("ControlOrMeta+z");
  await phrase("hal").waitFor();
  await page
    .locator(".tab.active:not(.dirty)")
    .filter({ hasText: "hall-phrases.yaml" })
    .waitFor();
  await page.keyboard.press("ControlOrMeta+w");
  console.log(
    "Completed and followed a custom sentence list into a nested file offline",
  );
}
