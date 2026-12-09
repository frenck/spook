import { describe, expect, it } from "vitest";
import {
  combinedTemplate,
  hasTemplate,
  isVisible,
  parseResult,
  plainValues,
} from "../src/elements/template-badge/template";

describe("the combined template", () => {
  it("puts every field that is set in a block, and ends in a mapping", () => {
    expect(
      combinedTemplate({
        icon: "mdi:{{ 'fire' if hot else 'snowflake' }}",
        content: "{{ states(entity) }}",
        label: "",
      }),
    ).toBe(
      "{% set spook_icon %}mdi:{{ 'fire' if hot else 'snowflake' }}{% endset %}" +
        "{% set spook_content %}{{ states(entity) }}{% endset %}" +
        '{{ {"icon": spook_icon, "content": spook_content} | to_json }}',
    );
  });

  it("is not there without a field", () => {
    expect(combinedTemplate({})).toBeUndefined();
    expect(combinedTemplate({ content: "", visible: null })).toBeUndefined();
  });

  it("takes what YAML makes of a yes or a number as text", () => {
    expect(combinedTemplate({ visible: false, content: 3 })).toBe(
      "{% set spook_content %}3{% endset %}" +
        "{% set spook_visible %}false{% endset %}" +
        '{{ {"content": spook_content, "visible": spook_visible} | to_json }}',
    );
  });
});

describe("plain text", () => {
  it("is not a template, and is used as it is", () => {
    const config = {
      icon: "mdi:sofa",
      content: " Living room ",
      visible: true,
    };

    expect(hasTemplate(config)).toBe(false);
    expect(plainValues(config)).toEqual({
      icon: "mdi:sofa",
      content: "Living room",
      visible: "true",
    });
  });

  it("is a template with an expression, a statement or a comment", () => {
    expect(hasTemplate({ content: "{{ 1 }}" })).toBe(true);
    expect(hasTemplate({ content: "{% if x %}x{% endif %}" })).toBe(true);
    expect(hasTemplate({ content: "{# note #}" })).toBe(true);
    expect(hasTemplate({ content: "{not one}" })).toBe(false);
  });
});

describe("the result", () => {
  it("is the mapping Home Assistant parsed, trimmed", () => {
    expect(
      parseResult({ icon: "\n  mdi:fire ", content: "21.5 °C", other: "x" }),
    ).toEqual({ icon: "mdi:fire", content: "21.5 °C" });
  });

  it("is read from text too, should Home Assistant send that", () => {
    expect(parseResult('{"content": "👻"}')).toEqual({ content: "👻" });
  });

  it("has no icon or picture where a template rendered None", () => {
    expect(
      parseResult({ icon: "None", picture: " None\n", content: "None" }),
    ).toEqual({ content: "None" });
  });

  it("is nothing when it is not a mapping", () => {
    expect(parseResult("mdi:fire")).toBeUndefined();
    expect(parseResult(["mdi:fire"])).toBeUndefined();
    expect(parseResult(null)).toBeUndefined();
    expect(parseResult(42)).toBeUndefined();
  });
});

describe("visible", () => {
  it("shows when it is not set", () => {
    expect(isVisible({})).toBe(true);
  });

  it("hides on nothing, or on a no", () => {
    for (const no of ["", "False", "false", "off", "No", "0", "none"]) {
      expect(isVisible({ visible: no })).toBe(false);
    }
  });

  it("shows on anything else", () => {
    for (const yes of ["True", "on", "1", "yes", "3 windows"]) {
      expect(isVisible({ visible: yes })).toBe(true);
    }
  });
});
