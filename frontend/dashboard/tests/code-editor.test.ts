import { describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import {
  findReferences,
  statesObjectHints,
  unknownEntityDiagnostics,
} from "../src/code-editor/enrich";

const hass = {
  states: { "light.kitchen": { state: "on", attributes: {} } },
  services: { light: {}, input_boolean: {} },
} as unknown as HomeAssistant;

describe("the template scanner of the code editor spike", () => {
  it("finds quoted entity IDs and the states.domain.object form", () => {
    const text = "{{ states('light.kitchen') }} {{ states.light.hall.state }}";

    expect(
      findReferences(text, new Set(["light"])).map(({ entityId }) => entityId),
    ).toEqual(["light.kitchen", "light.hall"]);
  });

  it("underlines only what does not exist", () => {
    const text =
      "{{ is_state('light.kitchen', 'on') and is_state('light.nope', 'on') }}";
    const [diagnostic, ...rest] = unknownEntityDiagnostics(text, hass);

    expect(rest).toEqual([]);
    expect(text.slice(diagnostic.from, diagnostic.to)).toBe("light.nope");
  });

  it("leaves text outside a template, and domains nothing runs, alone", () => {
    const text =
      "light.nope outside {{ trigger.to_state }} {{ 'foo.bar' }} {{ value.attributes }}";

    expect(unknownEntityDiagnostics(text, hass)).toEqual([]);
  });

  it("suggests the function for states.domain.object.state and attributes", () => {
    const text =
      "{{ states.light.kitchen.state }} {{ states.light.kitchen.attributes.brightness }} {{ states.light.kitchen.last_changed }} {{ states.light.kitchen.state_with_unit }}";
    const hints = statesObjectHints(text, new Set(["light"]));

    expect(hints.map((hint) => text.slice(hint.from, hint.to))).toEqual([
      "states.light.kitchen.state",
      "states.light.kitchen.attributes.brightness",
    ]);
    expect(hints.map((hint) => hint.message)).toEqual([
      "Use states('light.kitchen'): it does not fail while light.kitchen is missing.",
      "Use state_attr('light.kitchen', 'brightness'): it does not fail while light.kitchen is missing.",
    ]);
  });

  it("rewrites the text when the replace button is pressed", () => {
    const text = "{{ states.light.kitchen.state }}";
    const [hint] = statesObjectHints(text, new Set(["light"]));
    const dispatch = vi.fn();

    hint.actions?.[0].apply({ dispatch }, hint.from, hint.to);

    expect(dispatch).toHaveBeenCalledWith({
      changes: { from: 3, to: 29, insert: "states('light.kitchen')" },
    });
  });
});
