import assert from "node:assert/strict";
import test from "node:test";

import { outdented } from "../../../../src/editor/blueprints/make/source.ts";
import { useEdit } from "../../../../src/editor/blueprints/make/use.ts";
import { sections } from "../../../../src/editor/configuration/sections.ts";
import { applyEdits } from "../../../../src/editor/yaml/spans.ts";
import { make } from "./making.ts";

const path = "my_blueprints/hall.yaml";

function used(text: string, kind: "automation" | "script", index = 0) {
  const section = sections(text, kind)[index];
  const { source, made } = make(outdented(section.text), {
    kind,
    inFile: true,
  });
  const edit = useEdit(section.text, source, path, made)!;
  const [start, end] = [edit.start, edit.end].map((at) => at + section.start);
  return applyEdits(text, [{ ...edit, start, end }]);
}

test("lets a draft use the blueprint", () => {
  const text = `alias: Hall
description: The light
mode: restart
triggers: []
actions:
  - delay: "17:00"
  - action: light.turn_on
    target: {entity_id: light.hall}
`;
  const { source, made } = make(text);
  assert.equal(
    applyEdits(text, [useEdit(text, source, path, made)!]),
    `alias: Hall
description: The light
use_blueprint:
  path: my_blueprints/hall.yaml
  input:
    delay: "17:00"
    light: light.hall
`,
  );
});

test("changes one automation of a file and nothing around it", () => {
  const text = `# Mine
- id: "1"
  alias: Hall
  triggers: []
  actions:
    - action: light.turn_on
      target: {entity_id: light.hall}
      data: {code: !secret hall_code}

- alias: Other
  actions: []
`;
  assert.equal(
    used(text, "automation"),
    `# Mine
- id: "1"
  alias: Hall
  use_blueprint:
    path: my_blueprints/hall.yaml
    input:
      light: light.hall
      code: !secret hall_code

- alias: Other
  actions: []
`,
  );
});

test("changes one script of a file", () => {
  const text = `hall:
  sequence:
    - action: light.turn_on
      target: {entity_id: light.hall}
stairs:
  sequence: []
`;
  assert.equal(
    used(text, "script"),
    `hall:
  use_blueprint:
    path: my_blueprints/hall.yaml
    input:
      light: light.hall
stairs:
  sequence: []
`,
  );
});

test("writes a draft that was on one line over several", () => {
  const text =
    '{"triggers": [], "actions": [{"action": "a.b", "target": {"entity_id": "light.hall"}}]}\n';
  const { source, made } = make(text);
  assert.equal(
    applyEdits(text, [useEdit(text, source, path, made)!]),
    `use_blueprint:
  path: my_blueprints/hall.yaml
  input:
    light: light.hall
`,
  );
});
