import { describe, expect, it } from "vitest";
import { quickFix } from "../src/code-editor/quick-fixes";
import type { TemplateCheckFinding } from "@spook/shared/websocket/template-check";

/*
 * The Replace button on what Spook's template checks find: only with one
 * certain replacement, only on exactly the wrong text, and only where the
 * replacement reads as the same kind of value.
 */

// A finding on the first time `marked` is in the text, the way Home
// Assistant places it.
const finding = (
  text: string,
  marked: string,
  key: string,
  placeholders: Record<string, string>,
): TemplateCheckFinding => {
  const from = text.indexOf(marked);
  return {
    from,
    to: from + marked.length,
    severity: "warning",
    kind: key,
    key,
    placeholders,
  };
};

const renamed = (text: string, marked = "light.hallway") =>
  finding(text, marked, "unknown_entity_renamed_to", {
    entity_id: "light.hallway",
    renamed_to: "light.hall",
    renamed_on: "2026-12-01",
  });

// What the text reads after the button.
const fixed = (text: string, found: TemplateCheckFinding) => {
  const fix = quickFix(found, text);
  return fix && text.slice(0, fix.from) + fix.replacement + text.slice(fix.to);
};

describe("a renamed entity", () => {
  it("is replaced in a template, inside its quotes, either quote", () => {
    for (const text of [
      "{{ states('light.hallway') }}",
      '{{ states("light.hallway") }}',
      "{{ is_state('light.hallway', 'on') }}",
    ]) {
      expect(fixed(text, renamed(text))).toBe(
        text.replace("light.hallway", "light.hall"),
      );
    }
  });

  it("is replaced spelled out after states", () => {
    const text = "{{ states.light.hallway.state }}";

    expect(fixed(text, renamed(text))).toBe("{{ states.light.hall.state }}");
  });

  it("is replaced as a plain YAML value, a quoted one, and in a list", () => {
    for (const text of [
      "entity_id: light.hallway\n",
      "entity_id: 'light.hallway'\n",
      'entity_id: "light.hallway"\n',
      "entity_id:\n  - light.kitchen\n  - light.hallway\n",
      "entity_id: [light.kitchen, light.hallway]\n",
    ]) {
      expect(fixed(text, renamed(text))).toBe(
        text.replace("light.hallway", "light.hall"),
      );
    }
  });

  it("is replaced in a template inside YAML, keeping the quotes of both", () => {
    for (const text of [
      `value_template: "{{ is_state('light.hallway', 'on') }}"\n`,
      `value_template: '{{ is_state(''light.hallway'', ''on'') }}'\n`,
      `value_template: "{{ is_state(\\"light.hallway\\", 'on') }}"\n`,
      "value_template: >\n  {{ is_state('light.hallway', 'on') }}\n",
    ]) {
      expect(fixed(text, renamed(text))).toBe(
        text.replace("light.hallway", "light.hall"),
      );
    }
  });

  it("is found in a finding on the whole template, when it is there once", () => {
    const text = "{{ states('light.hallway') ~ states('light.kitchen') }}";
    const whole = renamed(text, text);

    expect(fixed(text, whole)).toBe(
      "{{ states('light.hall') ~ states('light.kitchen') }}",
    );
  });

  it("gets no button when the whole template holds it twice", () => {
    const text = "{{ states('light.hallway') ~ states('light.hallway') }}";

    expect(quickFix(renamed(text, text), text)).toBeUndefined();
  });

  it("is not found inside a longer name", () => {
    const text = "{{ states('light.hallway_lamp') ~ states('light.hallway') }}";

    expect(fixed(text, renamed(text, text))).toBe(
      "{{ states('light.hallway_lamp') ~ states('light.hall') }}",
    );
    const only = "{{ states('light.hallway_lamp') }}";
    expect(quickFix(renamed(only, only), only)).toBeUndefined();
  });

  it("gets no button when the range holds other text than the entity ID", () => {
    const text = "{{ states('Light.Hallway') }}";

    expect(quickFix(renamed(text, "Light.Hallway"), text)).toBeUndefined();
  });

  it("gets no button without where it was renamed to", () => {
    const text = "{{ states('light.hallway') }}";
    const found = renamed(text);
    delete found.placeholders.renamed_to;

    expect(quickFix(found, text)).toBeUndefined();
  });
});

describe("a guess at an entity", () => {
  const guessed = (text: string, entityId: string, didYouMean: string) =>
    finding(text, entityId, "unknown_entity_renamed", {
      entity_id: entityId,
      did_you_mean: didYouMean,
    });

  it("gets no button when it is a likeness", () => {
    const text = "entity: light.bedrom\n";

    expect(
      quickFix(guessed(text, "light.bedrom", "light.bedroom"), text),
    ).toBeUndefined();
  });

  it("is replaced when it is the same entity ID in lower case", () => {
    const text = "type: tile\nentity: Light.Kitchen\n";

    expect(fixed(text, guessed(text, "Light.Kitchen", "light.kitchen"))).toBe(
      "type: tile\nentity: light.kitchen\n",
    );
  });
});

describe("an attribute or a state", () => {
  const attribute = (text: string, written: string, suggestion: string) =>
    finding(text, written, "unknown_attribute_suggestion", {
      entity_id: "light.kitchen",
      attribute: written,
      suggestion,
    });
  const state = (text: string, written: string, suggestion: string) =>
    finding(text, written, "unknown_state_suggestion", {
      entity_id: "light.kitchen",
      state: written,
      suggestion,
    });

  it("is replaced with the suggestion, in a template and in YAML", () => {
    const template = "{{ state_attr('light.kitchen', 'brightnes') }}";
    const spelled = "{{ states.light.kitchen.attributes.brightnes }}";
    const yaml = "attribute: brightnes\n";

    for (const text of [template, spelled, yaml]) {
      expect(fixed(text, attribute(text, "brightnes", "brightness"))).toBe(
        text.replace("brightnes", "brightness"),
      );
    }
  });

  it("is replaced with a state that YAML would read otherwise, when quoted", () => {
    for (const text of [
      "{{ is_state('light.kitchen', 'of') }}",
      "to: 'of'\n",
      'to: "of"\n',
      "{{ states('light.kitchen') in ['on', 'of'] }}",
    ]) {
      expect(fixed(text, state(text, "of", "off"))).toBe(
        text.replace(/\bof\b/, "off"),
      );
    }
  });

  it("gets no button where the suggestion would read as something else", () => {
    // Plain YAML reads `off` as false.
    const plain = "to: of\n";
    expect(quickFix(state(plain, "of", "off"), plain)).toBeUndefined();

    // A quote, or a backslash, would end or escape the string.
    const quoted = "{{ is_state('climate.hall', 'heat cool') }}";
    expect(
      quickFix(state(quoted, "heat cool", "heat'cool"), quoted),
    ).toBeUndefined();
    expect(
      quickFix(state(quoted, "heat cool", "heat\\cool"), quoted),
    ).toBeUndefined();

    // A space has no place in a plain name, nor a name that starts with a
    // number after `states.`.
    const named = "{{ states.light.kitchen.attributes.brightnes }}";
    expect(
      quickFix(attribute(named, "brightnes", "bright ness"), named),
    ).toBeUndefined();
    expect(
      quickFix(attribute(named, "brightnes", "1brightness"), named),
    ).toBeUndefined();
  });

  it("keeps a state with a space, inside its quotes", () => {
    const text = "{{ is_state('climate.hall', 'heat col') }}";

    expect(fixed(text, state(text, "heat col", "heat cool"))).toBe(
      "{{ is_state('climate.hall', 'heat cool') }}",
    );
  });

  it("gets no button without a suggestion", () => {
    const text = "{{ is_state('light.kitchen', 'blue') }}";
    const found = finding(text, "blue", "unknown_state", {
      entity_id: "light.kitchen",
      state: "blue",
    });

    expect(quickFix(found, text)).toBeUndefined();
  });
});

describe("any other finding", () => {
  it("gets no button", () => {
    const text = "{{ states('light.gone') }}";

    for (const [key, placeholders] of [
      ["unknown_entity", { entity_id: "light.gone" }],
      [
        "unknown_entity_deleted",
        {
          entity_id: "light.gone",
          deleted_on: "2026-12-01",
          was_provided_by: "hue",
        },
      ],
      ["unknown_function", { name: "states" }],
    ] as const) {
      expect(
        quickFix(finding(text, "light.gone", key, { ...placeholders }), text),
      ).toBeUndefined();
    }
  });
});
