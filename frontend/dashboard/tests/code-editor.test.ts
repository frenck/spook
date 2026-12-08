import { describe, expect, it } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import {
  findReferences,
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
      findReferences(text, new Set(["light"])).map(
        ({ entityId, attributeStyle }) => [entityId, attributeStyle],
      ),
    ).toEqual([
      ["light.kitchen", false],
      ["light.hall", true],
    ]);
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
});
