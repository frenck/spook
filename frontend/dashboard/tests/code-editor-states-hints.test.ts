import { describe, expect, it } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import {
  findStatesHints,
  knownDomains,
  yamlQuoteAt,
  yamlQuoteReader,
} from "../src/code-editor/states-hints";

const LIGHT = new Set(["light", "sensor"]);

const written = (text: string, yaml = false) =>
  findStatesHints(text, LIGHT, yaml).map(({ from, to }) =>
    text.slice(from, to),
  );

const replacements = (text: string, yaml = false) =>
  findStatesHints(text, LIGHT, yaml).map(({ replacement }) => replacement);

describe("the states hint of the code editor", () => {
  it("finds .state and one attribute, and what replaces them", () => {
    const text =
      "{{ states.light.kitchen.state }} {% if states.sensor.hall.attributes.unit_of_measurement %}";

    expect(written(text)).toEqual([
      "states.light.kitchen.state",
      "states.sensor.hall.attributes.unit_of_measurement",
    ]);
    expect(findStatesHints(text, LIGHT)).toMatchObject([
      { entityId: "light.kitchen", replacement: "states('light.kitchen')" },
      {
        entityId: "sensor.hall",
        replacement: "state_attr('sensor.hall', 'unit_of_measurement')",
      },
    ]);
  });

  it("leaves the rest of the object alone: no function says it", () => {
    expect(
      written(
        "{{ states.light.kitchen.last_changed }} {{ states.light.kitchen.state_with_unit }} {{ states.light.kitchen.attributes }} {{ states.light.kitchen }}",
      ),
    ).toEqual([]);
  });

  it("stays outside text, comments and domains nothing runs", () => {
    expect(
      written(
        "states.light.kitchen.state {# states.light.kitchen.state #} {{ states.vacuum.robot.state }}",
      ),
    ).toEqual([]);
  });

  it("leaves a states that belongs to something else alone", () => {
    expect(
      written(
        "{{ trigger.states.light.kitchen.state }} {{ my_states.light.kitchen.state }}",
      ),
    ).toEqual([]);
  });

  it("finds it in a template that is still being typed", () => {
    expect(written("{{ states.light.kitchen.state ")).toEqual([
      "states.light.kitchen.state",
    ]);
  });

  it("finds several, right after one another", () => {
    expect(
      written("{{ (states.light.a.state,states.light.b.state) }}"),
    ).toEqual(["states.light.a.state", "states.light.b.state"]);
  });

  it("takes double quotes in a single quoted YAML string", () => {
    const text = [
      "content: '{{ states.light.kitchen.state }}'",
      'title: "{{ states.light.kitchen.attributes.friendly_name }}"',
      "text: >",
      "  {{ states('light.hall') ~ states.light.kitchen.state }}",
    ].join("\n");

    expect(replacements(text, true)).toEqual([
      'states("light.kitchen")',
      "state_attr('light.kitchen', 'friendly_name')",
      "states('light.kitchen')",
    ]);
  });

  it("reads a single quoted YAML string over several lines", () => {
    const text = [
      "\n",
      "value: '{{",
      "  states.light.kitchen.state",
      "}}'",
      "other: >",
      "  {{ states.light.kitchen.state }}",
    ].join("\n");

    expect(replacements(text, true)).toEqual([
      'states("light.kitchen")',
      "states('light.kitchen')",
    ]);
  });

  it("reads a YAML string, not what looks like YAML inside it", () => {
    expect(
      replacements(
        "content: 'Status:\n - {{ states.light.kitchen.state }}'\nnext: '{{\n  key: {{ states.light.kitchen.state }}'",
        true,
      ),
    ).toEqual(['states("light.kitchen")', 'states("light.kitchen")']);
    expect(
      replacements(
        'content: "6\\" cabinet\'s light: {{ states.light.kitchen.state }}"\nplain: it\'s {{ states.light.kitchen.state }}',
        true,
      ),
    ).toEqual(["states('light.kitchen')", "states('light.kitchen')"]);
    expect(
      replacements(
        "text: |\n  it's a 'start\n  {{ states.light.kitchen.state }}\nafter: '{{ states.light.kitchen.state }}'",
        true,
      ),
    ).toEqual(["states('light.kitchen')", 'states("light.kitchen")']);
  });

  it("knows where a block scalar of a list item ends", () => {
    expect(
      replacements(
        "- content: |\n    it's {{ states.light.kitchen.state }}\n  title: '{{ states.light.kitchen.state }}'\n- |\n  it's\n- '{{ states.light.kitchen.state }}'",
        true,
      ),
    ).toEqual([
      "states('light.kitchen')",
      'states("light.kitchen")',
      'states("light.kitchen")',
    ]);
  });

  it("reads quoted strings in a flow collection", () => {
    expect(
      replacements(
        "values: ['{{ states.light.kitchen.state }}', \"{{ states.light.kitchen.state }}\"]\nmap: {a: b, c: '{{\n  states.light.kitchen.state }}'}\nplain: [it's {{ states.light.kitchen.state }}]",
        true,
      ),
    ).toEqual([
      'states("light.kitchen")',
      "states('light.kitchen')",
      'states("light.kitchen")',
      "states('light.kitchen')",
    ]);
  });

  it("leaves what Jinja prints as it is alone", () => {
    expect(
      written(
        "{% raw %}{{ states.light.a.state }}{% endraw %} {# {{ states.light.c.state }} #} {{ states.light.kitchen.state }} {%- raw -%}{{ states.light.b.state }}",
      ),
    ).toEqual(["states.light.kitchen.state"]);
  });

  it("reads a Jinja string written inside a double quoted YAML string", () => {
    expect(
      written(
        'value: "{{ is_state(\\"light.a\\", \\"on\\") and states.light.kitchen.state }} {{ \\"states.light.b.state\\" }}"',
        true,
      ),
    ).toEqual(["states.light.kitchen.state"]);
  });

  it("leaves a method of the attributes alone", () => {
    expect(
      written(
        "{{ states.light.kitchen.attributes.get('brightness', 0) }} {{ states.light.kitchen.attributes.items () }}",
      ),
    ).toEqual([]);
  });

  it("leaves text inside a string of Jinja alone", () => {
    expect(
      written(
        `{{ 'states.light.kitchen.state' }} {{ "it's states.light.a.state" }} {{ 'x\\' states.light.b.state' ~ states.light.c.state }}`,
      ),
    ).toEqual(["states.light.c.state"]);
    expect(
      replacements(
        "value: '{{ is_state(''light.a'', ''on'') and states.light.kitchen.state }}'",
        true,
      ),
    ).toEqual(['states("light.kitchen")']);
  });

  it("stays quiet when the template makes its own states", () => {
    for (const own of [
      "{% set states = {} %}",
      "{%- set a, states = 1, {} %}",
      "{% for states in groups %}{% endfor %}",
      "{% for states, label in pairs %}{% endfor %}",
      "{% for (label, states) in pairs %}{% endfor %}",
      "{% set states, label = pair %}",
      "{% set state_attr = {} %}",
      "{% with x = 1, states = {} %}{% endwith %}",
      "{% macro state_attr(entity, name) %}{% endmacro %}",
      "{% macro show(entity, states) %}{% endmacro %}",
      "{% with states = {} %}{% endwith %}",
    ]) {
      expect(written(`${own}{{ states.light.kitchen.state }}`)).toEqual([]);
    }
    expect(
      written(
        "variables:\n  states: {}\nvalue: '{{ states.light.kitchen.state }}'",
        true,
      ),
    ).toEqual([]);
    expect(
      written("{% set my_states = {} %}{{ states.light.kitchen.state }}"),
    ).toEqual(["states.light.kitchen.state"]);
  });

  it("keeps single quotes outside YAML, whatever comes before", () => {
    expect(replacements("It's {{ states.light.kitchen.state }}")).toEqual([
      "states('light.kitchen')",
    ]);
  });

  it("knows a domain by an entity or an action", () => {
    const hass = {
      states: { "light.kitchen": {} },
      services: { notify: {} },
    } as unknown as HomeAssistant;

    expect([...knownDomains(hass)].sort()).toEqual(["light", "notify"]);
  });
});

describe("yamlQuoteReader", () => {
  // Quotes over lines, a block scalar, a flow list and a quote in plain
  // text: everything `yamlQuoteAt` reads past.
  const text = [
    "a: 'one",
    "  two' {{ x }}",
    "b: |",
    "  'not a quote",
    'c: "{{ y }}"',
    "d: [x, 'z']",
    "e: Bob's {{ z }}",
    'f: "end',
  ].join("\n");

  it("says what `yamlQuoteAt` says, at every place in order", () => {
    const read = yamlQuoteReader(text);
    for (let position = 0; position <= text.length; position++) {
      expect(read(position), `at ${position}`).toBe(
        yamlQuoteAt(text, position),
      );
    }
  });

  it("reads from the top again for a place before the last", () => {
    const read = yamlQuoteReader(text);
    const inside = text.indexOf("{{ y }}");
    expect(read(text.length)).toBe(yamlQuoteAt(text, text.length));
    expect(read(inside)).toBe('"');
    expect(read(3)).toBeUndefined();
  });
});
