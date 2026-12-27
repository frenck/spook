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
              text: line.textContent.replaceAll("\u00a0", " ").trimEnd(),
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
    await reads(trigger + 'to:\n      - home\n      - "on"\n      -');
    // An empty item ends the list. The next key goes below "to".
    await keyboard.press("Escape");
    await keyboard.press("Enter");
    await reads(trigger + 'to:\n      - home\n      - "on"');
    await keyboard.type("id: x");
    await reads(trigger + 'to:\n      - home\n      - "on"\n    id: x');
    await finish();
  }

  // Suggestions open while you type a key, without asking for them. Prose has
  // none, because Enter would replace what you wrote.
  await start("alias: Smart\n");
  await keyboard.type("mod", { delay: 80 });
  await suggestions.filter({ hasText: /^mode/ }).first().waitFor();
  await keyboard.press("Enter");
  await lines.filter({ hasText: /^mode:/ }).waitFor();
  await finish();
  for (const prose of ["description: ", "description: >\n  "]) {
    await start("alias: Smart home\n" + prose);
    await keyboard.type("Sma", { delay: 80 });
    await page.waitForTimeout(1000);
    await expect(suggestions).toHaveCount(0);
    await keyboard.press("Enter");
    await reads("alias: Smart home\n" + prose + "Sma");
    await finish();
  }

  // Every Enter lands where the next line goes, also behind a dash.
  for (const delay of [100, 0]) {
    await start("alias: Smart\nactions:\n  ");
    const rows = ["- if:", "- condition: a", "id: b", "- condition: c"];
    for (const row of rows) {
      await keyboard.type(row, { delay });
      await keyboard.press("Escape");
      await keyboard.press("Enter");
      // Nobody types the next line within a few milliseconds.
      await page.waitForTimeout(150);
    }
    await reads(
      "alias: Smart\nactions:\n  - if:\n      - condition: a\n" +
        "        id: b\n      - condition: c",
    );
    await finish();
  }

  // The text gets its line right away, also for who types |- or Enter.
  for (const typed of ["text: |", "text: |-", "text: >\n"]) {
    await start("alias: Smart\nvariables:\n  ");
    await keyboard.type(typed, { delay: 150 });
    await page.waitForTimeout(150);
    await keyboard.type("Hello", { delay: 50 });
    await reads("alias: Smart\nvariables:\n  " + typed.trim() + "\n    Hello");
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

  await start("alias: Smart\ntriggers:\n  ");
  await keyboard.type("- hallway on for 5m", { delay: 80 });
  await suggestions.filter({ hasText: "light.hallway" }).first().click();
  await reads(
    "alias: Smart\ntriggers:\n  - trigger: state\n" +
      '    entity_id: light.hallway\n    to: "on"\n    for: "00:05:00"',
  );
  await finish();

  for (const [typed, written] of [
    ["every 15m", 'trigger: time_pattern\n    minutes: "/15"'],
    ["7:30", 'trigger: time\n    at: "07:30:00"'],
  ]) {
    await start("alias: Smart\ntriggers:\n  ");
    await keyboard.type("- " + typed, { delay: 80 });
    await suggestions.filter({ hasText: typed }).first().click();
    await reads("alias: Smart\ntriggers:\n  - " + written);
    await finish();
  }

  const template = "alias: Smart\nvariables:\n  lit: >\n    ";
  await start(template);
  await keyboard.type("{% if hallway on", { delay: 80 });
  await suggestions.filter({ hasText: "is_state" }).first().click();
  await keyboard.type(" %}");
  await keyboard.press("Escape");
  await keyboard.press("Enter");
  await keyboard.type("yes");
  await reads(
    template +
      "{% if is_state('light.hallway', 'on') %}\n      yes\n    {% endif %}",
  );
  await finish();

  await start(template + "{{ states('sensor.a') > 5 }}");
  await keyboard.press("Enter");
  await reads(template + "{{ states('sensor.a') | float > 5 }}");
  await finish();

  // A # would end up in the result of a template.
  await start(template + "{% if a %}\n      b\n    {% endif %}");
  await keyboard.press("ControlOrMeta+/");
  await reads(template + "{% if a %}\n      b\n    {# {% endif %} #}");
  await keyboard.press("ControlOrMeta+/");
  await reads(template + "{% if a %}\n      b\n    {% endif %}");
  for (let row = 0; row < 3; row++) await keyboard.press("ArrowUp");
  await keyboard.press("ControlOrMeta+/");
  await lines.filter({ hasText: /^\s*#\slit:/ }).waitFor();
  await finish();

  const refactor = async (name) => {
    await keyboard.press("ControlOrMeta+.");
    await page
      .locator(".action-widget .monaco-list-row:visible")
      .filter({ hasText: name })
      .click();
  };
  await start(actions + "- delay: 1\n  - delay: 2");
  await refactor("Move Up");
  await reads(actions + "- delay: 2\n  - delay: 1");
  // The cursor went along, so this is about the same step.
  await refactor("Disable");
  await reads(actions + "- delay: 2\n    enabled: false\n  - delay: 1");
  await finish();

  await start(actions);
  await keyboard.type("- 5m", { delay: 80 });
  await suggestions.filter({ hasText: "5m" }).first().click();
  await reads(actions + '- delay: "00:05:00"');
  await finish();

  await start(actions);
  await keyboard.type("- hallway 50%", { delay: 80 });
  await suggestions.filter({ hasText: "50%" }).first().click();
  await reads(
    actions +
      "- action: light.turn_on\n    target:\n      entity_id: light.hallway\n" +
      "    data:\n      brightness_pct: 50",
  );
  await refactor("Switch back after a while");
  await keyboard.type("00:01:00");
  await reads(
    actions +
      "- action: light.turn_on\n    target:\n      entity_id: light.hallway\n" +
      '    data:\n      brightness_pct: 50\n  - delay: "00:01:00"\n' +
      "  - action: light.turn_off\n    target:\n      entity_id: light.hallway",
  );
  await finish();

  await start(actions);
  await keyboard.type("- all lights off", { delay: 80 });
  await suggestions.filter({ hasText: "All" }).first().click();
  await reads(
    actions + "- action: light.turn_off\n    target:\n      entity_id: all",
  );
  await finish();

  await start(template);
  await keyboard.type("{{ lights on", { delay: 80 });
  await suggestions.filter({ hasText: "count" }).first().click();
  await expect(lines.filter({ hasText: "| list | count" })).toHaveCount(1);
  await finish();

  await start(actions + "- if: []\n    then:\n      - delay: 1");
  for (let row = 0; row < 2; row++) await keyboard.press("ArrowUp");
  await refactor("Convert to choose");
  await reads(
    actions +
      "- choose:\n      - conditions: []\n        sequence:\n          - delay: 1",
  );
  await finish();

  const quoted = "alias: Smart\nvariables:\n  lit: ";
  await start(quoted + '"{{ is_state(1, 2) }}"');
  await refactor("Convert to a > text block");
  await reads(quoted + ">-\n    {{ is_state(1, 2) }}");
  await refactor("Convert to quoted text");
  await reads(quoted + '"{{ is_state(1, 2) }}"');
  await finish();

  await start(quoted + "{a: 1, b: [x, y]}");
  await refactor("Convert to separate lines");
  await reads(quoted.trim() + "\n    a: 1\n    b:\n      - x\n      - y");
  await finish();

  await start(
    "alias: Smart\nvariables:\n  one: &one\n    a: 1\n  two:\n    <<: *one\n    b: 2",
  );
  await keyboard.press("ArrowUp");
  await refactor("Replace all aliases and anchors");
  await reads(
    "alias: Smart\nvariables:\n  one:\n    a: 1\n  two:\n    a: 1\n    b: 2",
  );
  await finish();

  // A tab looks like the spaces that replace it. Only its error goes away.
  const errors = page.locator(".monaco-editor .squiggly-error:visible");
  const complete = "alias: Smart\ntriggers: []\nactions: []\nvariables:\n";
  await start(complete + "\tone: 1\n\ttwo: 2");
  await errors.first().waitFor();
  await refactor("Replace tabs with spaces");
  await expect(errors).toHaveCount(0);
  await reads(complete + "  one: 1\n  two: 2");
  await finish();

  await start(actions + "- delay: 5");
  await refactor("Make this a variable");
  await page.locator(".quick-input-widget:visible input").fill("pause");
  await keyboard.press("Enter");
  await reads(
    'alias: Smart\nvariables:\n  pause: 5\nactions:\n  - delay: "{{ pause }}"',
  );
  await finish();
  console.log(
    "Typed, pasted and wrapped YAML that Spook completed, and undid it",
  );
}
