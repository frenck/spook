import { describe, expect, it, vi } from "vitest";
import type { HassService } from "@spook/shared/hass";
import {
  actionFields,
  type ActionHelpContext,
  completionSources,
  completionsAt,
  helpCard,
  hoverAt,
  inPlainYaml,
  installActionHelp,
  yamlScalar,
} from "../src/code-editor/action-help";
import { placeAt } from "../src/code-editor/yaml-place";

const TURN_ON: HassService = {
  name: "Turn on",
  description: "Turns on one or more [lights](https://example.com).",
  fields: {
    transition: { name: "Transition", example: 60 },
    brightness_pct: { name: "Brightness", required: true },
    advanced_fields: {
      collapsed: true,
      fields: {
        flash: {
          selector: {
            select: { options: ["long", "short"], translation_key: "flash" },
          },
        },
        white: { advanced: true, selector: { constant: { value: true } } },
      },
    },
  },
};

const SERVICES = {
  light: { turn_on: TURN_ON, toggle: { fields: {} } },
  notify: {
    notify: {
      fields: {
        message: { required: true },
        data: { selector: { object: {} } },
      },
    },
  },
  input_boolean: {
    turn_on: { fields: {} },
  },
  // A script's fields are named by whoever wrote it.
  script: {
    morning: { fields: { "01": {}, "a: b": {}, plain: {} } },
  },
};

// Home Assistant's translations: only the name of `light.turn_on`, and the
// label of one option.
const TRANSLATED: Record<string, string> = {
  "component.light.services.turn_on.name": "Switch on",
  "component.light.selector.flash.options.long": "Long flash",
  "spook.required": "Required",
  "spook.example": "Example: {example}",
};

const context: ActionHelpContext = {
  hass: {
    services: SERVICES,
    localize: (key) => TRANSLATED[key] ?? "",
  },
  translate: (key, values) =>
    (TRANSLATED[key] ?? "").replace("{example}", String(values?.example ?? "")),
  stringKey: (key) => `spook.${key.replace("action_help.", "")}`,
  source: "👻 Spook",
};

// The cursor is where the `‸` is.
const complete = (text: string) => {
  const position = text.indexOf("‸");
  const place = placeAt(
    text.slice(0, position) + text.slice(position + 1),
    position,
  );
  return place && completionsAt(place, context);
};

const labels = (text: string) =>
  complete(text)?.options.map((option) => option.label);

describe("completionsAt", () => {
  it("offers every action after action:", () => {
    const result = complete("- action: li‸");
    expect(result?.from).toBe(10);
    expect(result?.options.map((option) => option.label)).toEqual([
      "light.turn_on",
      "light.toggle",
      "notify.notify",
      "input_boolean.turn_on",
      "script.morning",
    ]);
    // Translated, or from `hass.services`, or nothing when it is the key.
    expect(result?.options[0]).toMatchObject({
      detail: "Switch on",
      section: "👻 Spook",
    });
    expect(result?.options[1].detail).toBeUndefined();
  });

  it("offers actions after service: and perform_action:", () => {
    expect(labels("- service: li‸")).toHaveLength(5);
    expect(labels("tap_action:\n  perform_action: li‸")).toHaveLength(5);
  });

  it("leaves the action of a card's tap_action alone", () => {
    expect(complete("tap_action:\n  action: to‸")).toBeUndefined();
  });

  it("leaves an action inside data alone", () => {
    expect(
      complete(
        [
          "- action: notify.notify",
          "  data:",
          "    data:",
          "      actions:",
          "        - action: OP‸",
        ].join("\n"),
      ),
    ).toBeUndefined();
  });

  it("offers the fields not written yet, sections too", () => {
    const result = complete(
      "- action: light.turn_on\n  data:\n    transition: 2\n    b‸",
    );
    expect(result?.options.map((option) => option.label)).toEqual([
      "brightness_pct",
      "flash",
      "white",
    ]);
    expect(result?.options[0]).toMatchObject({
      apply: "brightness_pct: ",
      detail: "Brightness",
      boost: 1,
    });
  });

  it("offers fields for the action of a card", () => {
    expect(
      labels(
        "tap_action:\n  action: perform-action\n  perform_action: light.turn_on\n  data:\n    t‸",
      ),
    ).toContain("transition");
  });

  it("offers no fields for an unknown action, or outside data", () => {
    expect(complete("- action: light.nope\n  data:\n    t‸")).toBeUndefined();
    expect(complete("- action: light.turn_on\n  target:\n    t‸")).toBe(
      undefined,
    );
  });

  it("offers the values of a field with a set of them", () => {
    const result = complete("- action: light.turn_on\n  data:\n    flash: ‸");
    expect(result?.options).toEqual([
      {
        label: "long",
        detail: "Long flash",
        apply: "long",
        section: "👻 Spook",
      },
      {
        label: "short",
        detail: undefined,
        apply: "short",
        section: "👻 Spook",
      },
    ]);
    expect(labels("- action: light.turn_on\n  data:\n    white: ‸")).toEqual([
      "true",
    ]);
  });

  it("leaves a step-like mapping in a variable or event data alone", () => {
    // Anything with `action:` and `data:` deeper under these is no step:
    // no fields, no values, no hover, at any depth.
    for (const holder of [
      "variables:\n  later",
      "event_data:\n  later",
      "variables:\n  steps:\n    deeper",
    ]) {
      const depth = holder.split("\n").length;
      const indent = "  ".repeat(depth);
      const step = `${holder}:\n${indent}action: light.turn_on\n${indent}data:\n${indent}  `;
      expect(complete(`${step}t‸`)).toBeUndefined();
      expect(complete(`${step}flash: ‸`)).toBeUndefined();

      const text = `${step}transition: 2`;
      expect(
        hoverAt(text, text.indexOf("transition"), context),
      ).toBeUndefined();
    }
  });

  it("puts a space after a colon that has none, like Home Assistant", () => {
    const result = complete("- action:‸");
    expect(result?.from).toBe(9);
    expect(result?.options[0].apply).toBe(" light.turn_on");
    expect(
      complete("- action: light.turn_on\n  data:\n    flash:‸")?.options[0]
        .apply,
    ).toBe(" long");
  });

  it("keeps a space before a comment right at the cursor", () => {
    expect(complete("- action: ‸# note")?.options[0].apply).toBe(
      "light.turn_on ",
    );
    expect(complete("- action: li‸ # note")?.options[0].apply).toBe(
      "light.turn_on",
    );
    // Not a comment without a space before it: text after the cursor.
    expect(complete("- action: li‸ght")).toBeUndefined();
  });

  it("quotes a field YAML would read as something else", () => {
    const result = complete("- action: script.morning\n  data:\n    ‸");
    expect(result?.options.map(({ label, apply }) => [label, apply])).toEqual([
      ["01", "'01': "],
      ["a: b", "'a: b': "],
      ["plain", "plain: "],
    ]);
  });

  it("knows a field written in quotes is written", () => {
    expect(
      labels(
        "- action: script.morning\n  data:\n    '01': 1\n    \"a: b\": 2\n    ‸",
      ),
    ).toEqual(["plain"]);
  });

  it("offers no values for a select that takes several", () => {
    const several: ActionHelpContext = {
      ...context,
      hass: {
        ...context.hass,
        services: {
          light: {
            turn_on: {
              fields: {
                colors: {
                  selector: { select: { options: ["red"], multiple: true } },
                },
                color: { selector: { select: { options: ["red"] } } },
              },
            },
          },
        },
      },
    };
    const values = (text: string) => {
      const position = text.indexOf("‸");
      const place = placeAt(text.replace("‸", ""), position);
      return place && completionsAt(place, several);
    };
    const step = "- action: light.turn_on\n  data:\n    ";

    expect(values(`${step}colors: r‸`)).toBeUndefined();
    expect(values(`${step}color: r‸`)?.options[0].label).toBe("red");
    // Its name is still offered.
    expect(values(`${step}c‸`)?.options.map((option) => option.label)).toEqual([
      "colors",
      "color",
    ]);
  });

  it("leaves a # inside a value alone, and keeps a comment after one", () => {
    expect(complete("- action: li‸#tag")).toBeUndefined();
    expect(complete("- action: li‸ #tag")?.options[0].apply).toBe(
      "light.turn_on",
    );
    expect(complete("- action: ‸#tag")?.options[0].apply).toBe(
      "light.turn_on ",
    );
  });

  it("offers no actions where an ancestor could not be read", () => {
    // Deeper than the walk up goes, under `variables`.
    const deep = Array.from(
      { length: 51 },
      (_, level) => `${"  ".repeat(level + 1)}level${level}:`,
    );
    const text = ["variables:", ...deep, `${"  ".repeat(52)}action: li‸`].join(
      "\n",
    );
    expect(complete(text)).toBeUndefined();

    // Shallow enough, and the same holds when it is an action.
    expect(labels("level:\n  more:\n    action: li‸")).toHaveLength(5);
  });

  it("knows a field written with escapes is written", () => {
    expect(
      labels(
        '- action: light.turn_on\n  data:\n    "\\u0074ransition": 1\n    ‸',
      ),
    ).not.toContain("transition");
  });

  it("offers no values for a free field", () => {
    expect(
      complete("- action: light.turn_on\n  data:\n    transition: ‸"),
    ).toBeUndefined();
  });
});

describe("hoverAt", () => {
  const text = [
    "- action: light.turn_on",
    "  data:",
    "    transition: 2",
    "    brightness_pct: 50",
  ].join("\n");

  it("explains an action", () => {
    const found = hoverAt(text, text.indexOf("turn_on"), context);
    expect(found).toMatchObject({
      from: 10,
      to: 23,
      help: {
        id: "light.turn_on",
        name: "Switch on",
        description: "Turns on one or more [lights](https://example.com).",
      },
    });
  });

  it("explains a field, with its example", () => {
    const found = hoverAt(text, text.indexOf("transition"), context);
    expect(found?.help).toMatchObject({
      id: "transition",
      name: "Transition",
      required: false,
      example: "60",
    });
  });

  it("says nothing about a value of a field, or an unknown action", () => {
    expect(hoverAt(text, text.indexOf("50"), context)).toBeUndefined();
    expect(hoverAt("- action: light.nope", 12, context)).toBeUndefined();
  });

  it("says nothing about what an object has from its prototype", () => {
    const action = "- action: __proto__.constructor";
    expect(
      hoverAt(action, action.indexOf("constructor"), context),
    ).toBeUndefined();

    const field = "- action: light.turn_on\n  data:\n    constructor: 1";
    expect(
      hoverAt(field, field.indexOf("constructor"), context),
    ).toBeUndefined();
  });
});

describe("yamlScalar", () => {
  it("keeps booleans, numbers and plain text as they are", () => {
    expect(yamlScalar(true)).toBe("true");
    expect(yamlScalar(12)).toBe("12");
    expect(yamlScalar("short")).toBe("short");
    expect(yamlScalar("color_loop")).toBe("color_loop");
    expect(yamlScalar("one-two.three")).toBe("one-two.three");
    expect(yamlScalar("it's")).toBe("it's");
  });

  it("gives a number with an exponent a dot, the way YAML 1.1 wants it", () => {
    expect(yamlScalar(1e-7)).toBe("1.0e-7");
    expect(yamlScalar(-2e-9)).toBe("-2.0e-9");
    expect(yamlScalar(1e21)).toBe("1.0e+21");
    expect(yamlScalar(1.5e-7)).toBe("1.5e-7");
    expect(yamlScalar(0.25)).toBe("0.25");
  });

  it("quotes text YAML would read as something else", () => {
    for (const [text, written] of [
      ["true", "'true'"],
      ["on", "'on'"],
      ["no", "'no'"],
      ["null", "'null'"],
      ["~", "'~'"],
      ["123", "'123'"],
      ["1.5", "'1.5'"],
      ["0x1f", "'0x1f'"],
      [".inf", "'.inf'"],
      ["1:30", "'1:30'"],
      ["2026-12-10", "'2026-12-10'"],
      ["", "''"],
    ]) {
      expect(yamlScalar(text)).toBe(written);
    }
  });

  it("writes line breaks and unprintable characters as escapes", () => {
    expect(yamlScalar("first\nsecond")).toBe('"first\\nsecond"');
    expect(yamlScalar("a\tb")).toBe('"a\\tb"');
    expect(yamlScalar('say "hi"\n')).toBe('"say \\"hi\\"\\n"');
    expect(yamlScalar("next\u0085line")).toBe('"next\\u0085line"');
    expect(yamlScalar("line\u2028break")).toBe('"line\\u2028break"');
  });

  it("quotes text that would break the YAML", () => {
    expect(yamlScalar("a: b")).toBe("'a: b'");
    expect(yamlScalar("a #b")).toBe("'a #b'");
    expect(yamlScalar("*star")).toBe("'*star'");
    expect(yamlScalar("- item")).toBe("'- item'");
    expect(yamlScalar("it's here: yes")).toBe("'it''s here: yes'");
    expect(yamlScalar(" padded")).toBe("' padded'");
  });
});

describe("helpCard", () => {
  it("shows the help as text, with the ghost", () => {
    const card = helpCard(context, {
      id: "brightness_pct",
      name: "Brightness",
      description: "How [bright](https://example.com) <b>it</b> gets.",
      required: true,
      example: "60",
    });
    expect(card.textContent).toBe(
      "brightness_pct BrightnessHow bright <b>it</b> gets.RequiredExample: 60👻 Spook",
    );
  });
});

describe("actionFields", () => {
  it("flattens the sections", () => {
    expect(Object.keys(actionFields(TURN_ON))).toEqual([
      "transition",
      "brightness_pct",
      "flash",
      "white",
    ]);
  });
});

// A syntax tree of nodes by name, innermost first.
const treeOf = (...names: string[]) => ({
  syntaxTree: () => ({
    length: 100,
    resolveInner: () =>
      names.reduceRight<object | null>(
        (parent, name) => ({ name, parent }),
        null,
      ),
  }),
});

describe("inPlainYaml", () => {
  it("takes plain YAML", () => {
    expect(inPlainYaml(treeOf("Literal", "Pair", "Template"), {}, 0, -1)).toBe(
      true,
    );
  });

  it("refuses strings, comments and templates", () => {
    for (const name of ["QuotedLiteral", "Comment", "Interpolation"]) {
      expect(inPlainYaml(treeOf(name, "Pair", "Template"), {}, 0, -1)).toBe(
        false,
      );
    }
  });

  it("refuses a place past where the tree reaches yet", () => {
    const codemirror = treeOf("Literal", "Pair", "Template");
    expect(inPlainYaml(codemirror, {}, 100, -1)).toBe(true);
    expect(inPlainYaml(codemirror, {}, 101, -1)).toBe(false);
  });

  it("refuses without a tree", () => {
    expect(inPlainYaml({}, {}, 0, -1)).toBe(false);
  });
});

// The config facet of `autocompletion`, the way CodeMirror provides it.
const fakeCodeMirror = (override: unknown[]) => {
  const facet = { name: "completionConfig" };
  return {
    facet,
    codemirror: {
      autocompletion: () => [[{ facet }], { other: true }],
      ...treeOf("Literal", "Pair", "Template"),
    },
    state: {
      facet: (asked: unknown) =>
        asked === facet ? { activateOnTyping: true, override } : undefined,
    },
  };
};

describe("completionSources", () => {
  it("finds the array Home Assistant handed as override", () => {
    const override: unknown[] = [];
    const { codemirror, state } = fakeCodeMirror(override);
    expect(completionSources(codemirror, state)).toBe(override);
  });

  it("finds nothing without an override", () => {
    const { codemirror, state } = fakeCodeMirror(undefined as never);
    expect(completionSources(codemirror, state)).toBeUndefined();
  });
});

describe("installActionHelp", () => {
  const install = (
    on: boolean,
    mode = "yaml",
    ownHass: ActionHelpContext["hass"] = context.hass,
  ) => {
    const override: ((context: unknown) => Promise<unknown>)[] = [];
    const { codemirror, state } = fakeCodeMirror(override);
    const appended: unknown[] = [];
    class StateEffect {
      static appendConfig = {
        of: (extension: unknown) => appended.push(extension),
      };
    }
    const hoverTooltip = vi.fn((source: unknown) => source);
    const view = Object.assign(
      new (class {
        static scrollIntoView = () => new StateEffect();
      })(),
      { state, dispatch: vi.fn() },
    );
    const editor = Object.assign(document.createElement("div"), { mode });
    const hass = {
      ...ownHass,
      loadBackendTranslation: vi.fn(() =>
        Promise.resolve(context.hass.localize),
      ),
    };

    installActionHelp(
      editor,
      view,
      { ...codemirror, hoverTooltip },
      {
        on: () => on,
        hass: () => hass as never,
        strings: () => Promise.resolve(context.translate),
        stringKey: context.stringKey,
        source: context.source,
      },
    );

    const text = "- action: li";
    const ask = () =>
      override[0]({
        state: { doc: { toString: () => text } },
        pos: text.length,
        explicit: false,
      });
    return { override, appended, hoverTooltip, hass, ask };
  };

  it("adds a source next to Home Assistant's, and a hover", async () => {
    const { override, appended, hoverTooltip, hass, ask } = install(true);
    expect(override).toHaveLength(1);
    expect(hoverTooltip).toHaveBeenCalledOnce();
    expect(appended).toHaveLength(1);

    const result = (await ask()) as { options: unknown[] };
    expect(result.options).toHaveLength(5);
    expect(hass.loadBackendTranslation).toHaveBeenCalledWith("services");
  });

  it("names actions by what the load returned, before a new hass is out", async () => {
    const { hass, ask } = install(true, "yaml", {
      ...context.hass,
      // Nothing loaded in this one yet.
      localize: () => "",
    });
    hass.loadBackendTranslation.mockImplementation(() =>
      Promise.resolve(context.hass.localize),
    );

    const result = (await ask()) as { options: { detail?: string }[] };
    expect(result.options[0].detail).toBe("Switch on");
  });

  it("offers nothing while switched off, or outside YAML", async () => {
    expect(await install(false).ask()).toBeNull();
    expect(await install(true, "jinja2").ask()).toBeNull();
  });
});
