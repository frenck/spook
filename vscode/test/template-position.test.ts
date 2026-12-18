import assert from "node:assert/strict";
import test from "node:test";
import { templatePosition } from "../src/editor/template-position.ts";

function complete(draft: string) {
  const text = draft.replace("⌖", "");
  const span = templatePosition(text, draft.indexOf("⌖"));
  if (!span) return;
  assert.equal(span.kind, "entity");
  return text.slice(0, span.start) + "light.room" + text.slice(span.end);
}

test("complete the whole entity ID inside a Jinja argument without changing YAML quoting", () => {
  for (const draft of [
    `value: "{{ states('light.⌖old') }}"`,
    `value: '{{ state_attr("light.⌖old", "color") }}'`,
    `value: '{{ is_state(''light.⌖old'', ''on'') }}'`,
    String.raw`value: "{{ is_state_attr(\"light.⌖old\", 'name', 'x') }}"`,
    `value: >-\r\n  👻 {% if has_value(\r\n    'light.⌖old') %}ok{% endif %}`,
    `value: |\n  {{ 'quoted }}' }} {{ states('light.⌖old') }}`,
    `value: "Status {{ states('light.⌖old`,
  ])
    assert.equal(complete(draft), draft.replace("light.⌖old", "light.room"));
});

test("offer suggestions immediately after the opening quote", () => {
  const yaml = `value: "{{ states('⌖`;
  assert.equal(complete(yaml), yaml.replace("⌖", "light.room"));
});

test("ignore comments, unrelated helpers, plain text, string contents and other arguments", () => {
  for (const draft of [
    `# {{ states('⌖') }}`,
    `value: >- # {{ states('⌖') }}\n  abc`,
    `value: "states('⌖')"`,
    `value: "{# {{ states('⌖') }} #}"`,
    `value: |\n  {% raw %}{{ states('⌖') }}{% endraw %}`,
    `value: |\n  {{ "states('⌖')" }}`,
    `value: "{{ foo.states('⌖') }}"`,
    `value: "{{ custom_states('⌖') }}"`,
    `value: "{{ is_state('light.x', '⌖') }}"`,
    `value: "{{ true }} states('⌖')"`,
    `"{{ states('⌖') }}": value`,
  ])
    assert.equal(complete(draft), undefined, draft);
});
