import assert from "node:assert/strict";
import test from "node:test";

import { argumentChoices } from "../../../../src/editor/templates/arguments/choices.ts";
import { templateHover } from "../../../../src/editor/templates/template-hover.ts";
import { jinjaPosition } from "../../../../src/editor/templates/template-position.ts";

const triggers = `triggers:
  - {trigger: state, id: motion, alias: Door, enabled: false}
  - {trigger: state, id: motion, alias: Hall}
  - {trigger: time, at: "08:00:00"}
  - {trigger: sun, id: night, enabled: false}
  - {trigger: event, id: "Jo's bell"}
`;

function source(raw: string, kind: "automation" | "script" = "automation") {
  const offset = raw.indexOf("⌖");
  assert.ok(offset >= 0);
  return {
    text: raw.replace("⌖", ""),
    kind,
    start: 130,
    offset,
    current: () => true,
  };
}

function action(expression: string) {
  return triggers + "actions:\n  - stop: >-\n      " + expression;
}

async function choices(section: ReturnType<typeof source>) {
  const position = jinjaPosition(section.text, section.offset);
  return position ? argumentChoices(section, position) : [];
}

test("offline trigger comparisons offer one entry per ID with automatic and disabled labels", async () => {
  for (const expression of [
    "{{ trigger.id == '⌖' }}",
    '{{ trigger.id != "⌖" }}',
    "{{ trigger.id in ['⌖', 'other'] }}",
    "{% if trigger.id not in ['other', '⌖'] %}yes{% endif %}",
  ]) {
    const items = await choices(source(action(expression)));
    assert.deepEqual(
      items.map((item) => item.value).sort(),
      ["2", "Jo's bell", "motion", "night"],
      expression,
    );
    const detail = (id: string) =>
      items.find((item) => item.value === id)!.detail ?? "";
    assert.match(detail("motion"), /2 triggers/i);
    assert.doesNotMatch(detail("motion"), /disabled/i);
    assert.match(detail("2"), /automatic/i);
    assert.match(detail("night"), /disabled/i);
    assert.equal(
      items.find((item) => item.value === "Jo's bell")!.insert,
      expression.includes('"⌖"') ? "Jo's bell" : "Jo\\'s bell",
    );
  }
});

test("trigger ID inserts escape the Jinja delimiter and enclosing YAML quotes", async () => {
  const section = source(
    triggers +
      `conditions:
  - condition: template
    value_template: "{{ trigger.id == '⌖' }}"`,
  );
  const item = (await choices(section)).find(
    (item) => item.value === "Jo's bell",
  );
  assert.equal(item?.insert, "Jo\\\\'s bell");
});

test("hover resolves only the selected ID, using section-relative offsets and live source guards", async () => {
  const section = source(action("{{ trigger.id in ['night', 'mo⌖tion'] }}"));
  const hover = await templateHover(section, section.offset);
  assert.ok(hover);
  assert.equal(section.text.slice(hover.start, hover.end), "motion");
  assert.equal(hover.card.title, "motion");
  assert.match(JSON.stringify(hover.card), /Door.*disabled.*Hall/i);
  assert.equal(
    await templateHover({ ...section, current: () => false }, section.offset),
    undefined,
  );
  const unknown = source(action("{{ trigger.id == 'mi⌖ssing' }}"));
  assert.equal(await templateHover(unknown, unknown.offset), undefined);
});

test("shadowed, unrelated and pre-run trigger references have no IDs or hover", async () => {
  const expression = "{{ trigger.id == 'mo⌖tion' }}";
  for (const section of [
    source(action("{% set trigger = {} %}" + expression)),
    source("variables:\n  trigger: {}\n" + action(expression)),
    source(action("{{ obj.trigger.id == 'mo⌖tion' }}")),
    source(action("{{ wait.trigger.id != 'mo⌖tion' }}")),
    source("sequence:\n  - stop: >-\n      " + expression, "script"),
    source(triggers + "trigger_variables:\n  before: >-\n    " + expression),
  ]) {
    assert.deepEqual(await choices(section), [], section.text);
    assert.equal(
      await templateHover(section, section.offset),
      undefined,
      section.text,
    );
  }
});

test("do not suggest IDs from conditions without a corresponding trigger", async () => {
  const section = source(
    triggers +
      `conditions:
  - condition: trigger
    id: [motion, missing]
actions:
  - stop: "{{- trigger.id == 'mo⌖tion' -}}"`,
  );
  const items = await choices(section);
  assert.ok(!items.some(({ value }) => value === "missing"));
  assert.match(
    items.find(({ value }) => value === "motion")?.card?.description ?? "",
    /1 condition reference/,
  );
});

test("a trigger's own variables see only their own ID, not wait trigger IDs", async () => {
  const text = `triggers:
  - trigger: state
    id: outside
  - trigger: event
    id: inside
    variables:
      which: "{{ trigger.id == '⌖' }}"
actions: []`;
  assert.deepEqual(
    (await choices(source(text))).map((item) => item.value),
    ["inside"],
  );
  const wait = source(
    triggers +
      `actions:
  - wait_for_trigger:
      - trigger: state
        id: waiting
        variables:
          which: "{{ trigger.id == '⌖' }}"`,
  );
  assert.deepEqual(await choices(wait), []);
});
