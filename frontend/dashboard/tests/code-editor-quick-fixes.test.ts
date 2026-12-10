import { describe, expect, it } from "vitest";
import { fitsAt, quickFix } from "../src/code-editor/quick-fixes";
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

describe("fitsAt", () => {
  it("says no once the quotes around the wrong text are gone", () => {
    const text = "to: 'of'\n";
    const fix = quickFix(
      finding(text, "of", "unknown_state_suggestion", {
        entity_id: "light.hall",
        state: "of",
        suggestion: "off",
      }),
      text,
    )!;

    expect(fitsAt(text, fix)).toBe(true);
    // The quotes taken away since: `off` would read as false.
    expect(fitsAt("to: of\n", { ...fix, from: 4, to: 6 })).toBe(false);
  });

  it("says no once the quoted value changed around the wrong text", () => {
    const text = "{{ is_state('person.me', 'not_hom') }}";
    const fix = quickFix(
      finding(text, "not_hom", "unknown_state_suggestion", {
        entity_id: "person.me",
        state: "not_hom",
        suggestion: "not_home",
      }),
      text,
    )!;
    const at = (changed: string) => ({
      ...fix,
      from: changed.indexOf("not_hom"),
      to: changed.indexOf("not_hom") + 7,
    });

    expect(fitsAt(text, fix)).toBe(true);
    // Unquoted, `not_home` would be a Jinja variable.
    const unquoted = "{{ is_state('person.me', not_hom) }}";
    expect(fitsAt(unquoted, at(unquoted))).toBe(false);
    // Grown inside the quotes: only a part of the value would change.
    for (const grown of [
      "{{ is_state('person.me', 'not_hom-x') }}",
      "{{ is_state('person.me', 'not_hom x') }}",
    ]) {
      expect(fitsAt(grown, at(grown))).toBe(false);
    }
  });

  it("says no to a plain value grown with a dash", () => {
    const text = "attribute: brightnes\n";
    const fix = quickFix(
      finding(text, "brightnes", "unknown_attribute_suggestion", {
        entity_id: "light.hall",
        attribute: "brightnes",
        suggestion: "brightness",
      }),
      text,
    )!;

    expect(fitsAt("attribute: brightnes-extra\n", fix)).toBe(false);
  });
});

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

  it("gets no button on a finding on the whole template", () => {
    // The finding may come from a variable that holds the ID, while the
    // same text in the template is only text.
    const text = "{{ states(lamp) }} light.hallway";

    expect(quickFix(renamed(text, text), text)).toBeUndefined();
  });

  it("gets no button inside a longer name", () => {
    const text = "{{ states('light.hallway_lamp') }}";
    const inside = { ...renamed(text), to: text.indexOf("light.hallway") + 13 };

    expect(quickFix(inside, text)).toBeUndefined();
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

const named0 = () => "{{ states.light.kitchen.attributes.foo_bar }}";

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

    // Jinja's quotes inside a plain YAML value: a colon or a hash would
    // break the YAML around them.
    const plainYaml =
      "message: Mode {{ state_attr('sensor.mode', 'foo bar') }}\n";
    expect(
      quickFix(attribute(plainYaml, "foo bar", "foo: bar"), plainYaml),
    ).toBeUndefined();
    expect(
      quickFix(attribute(plainYaml, "foo bar", "foo #bar"), plainYaml),
    ).toBeUndefined();
    // A tab reads as a space, and is not one.
    expect(
      quickFix(attribute(plainYaml, "foo bar", "foo\tbar"), plainYaml),
    ).toBeUndefined();

    // After a dot, a mapping method's name is the method, not the
    // attribute: only inside quotes is it the attribute.
    const method = "{{ states.light.kitchen.attributes.Values }}";
    expect(
      quickFix(attribute(method, "Values", "values"), method),
    ).toBeUndefined();
    const subscripted = "{{ states.light.kitchen.attributes['Values'] }}";
    expect(fixed(subscripted, attribute(subscripted, "Values", "values"))).toBe(
      "{{ states.light.kitchen.attributes['values'] }}",
    );

    // An attribute with a dot would read as two lookups after
    // `.attributes.`: only an entity ID has one.
    expect(
      quickFix(attribute(named0(), "foo_bar", "foo.bar"), named0()),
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
