import { describe, expect, it, vi } from "vitest";
import type { HassEntity } from "@spook/shared/hass";
import {
  entityValues,
  installStateValues,
  jinjaCharacters,
  type StateValuesContext,
  tokenize,
  valueCompletions,
  valuePlaceAt,
} from "../src/code-editor/state-values";

const entity = (
  entity_id: string,
  state: string,
  attributes: Record<string, unknown> = {},
): HassEntity => ({
  entity_id,
  state,
  attributes,
  last_changed: "",
  last_updated: "",
});

const STATES: Record<string, HassEntity> = Object.fromEntries(
  [
    entity("light.kitchen", "on", { effect_list: ["rainbow", "colorloop"] }),
    entity("climate.living_room", "heat", {
      hvac_modes: ["off", "heat"],
      hvac_action: "heating",
      preset_modes: ["eco", "away"],
      preset_mode: null,
    }),
    entity("select.mode", "Quiet", {
      options: ["Quiet", "Loud", "it's", "a: b", "{{ x }}"],
    }),
    entity("sensor.washer", "running", {
      device_class: "enum",
      options: ["idle", "running"],
    }),
    entity("sensor.season", "winter", { options: ["summer"] }),
    entity("sensor.temperature", "21.5", { unit_of_measurement: "°C" }),
    entity("select.speed", "1", { options: ["1", "2"] }),
    entity("lock.front", "locked", { supported_features: 0 }),
    entity("lock.back", "locked", { supported_features: 1 }),
    entity("alarm_control_panel.house", "disarmed", {
      supported_features: 2 | 8,
    }),
    entity("person.frenck", "home"),
    entity("device_tracker.router", "home", { source_type: "router" }),
    entity("zone.home", "0"),
    entity("zone.work", "0", { friendly_name: "Work" }),
    entity("zone.park", "0", { friendly_name: "Park", passive: true }),
    entity("binary_sensor.door", "off", { device_class: "door" }),
    entity("media_player.tv", "off"),
  ].map((state) => [state.entity_id, state]),
);

const TRANSLATED: Record<string, string> = {
  "state.default.unavailable": "Unavailable",
  "state.default.unknown": "Unknown",
  "component.light.entity_component._.state.on": "On",
  "component.light.entity_component._.state.off": "Off",
  "component.climate.entity_component._.state.heat": "Heat",
  "component.climate.entity_component._.state_attributes.hvac_action.state.heating":
    "Heating",
  "component.binary_sensor.entity_component._.state.off": "Off",
  "component.binary_sensor.entity_component.door.state.off": "Closed",
  "component.washer.entity.sensor.program.state.running": "Washing",
};

const context: StateValuesContext = {
  hass: {
    states: STATES,
    entities: {
      "sensor.washer": {
        entity_id: "sensor.washer",
        platform: "washer",
        translation_key: "program",
      },
    },
    localize: (key) => TRANSLATED[key] ?? "",
  },
  source: "👻 Spook",
};

/** The place at `‸`, in a template or in YAML. */
const place = (marked: string, yaml = false) =>
  valuePlaceAt(marked.replace("‸", ""), marked.indexOf("‸"), yaml);

const values = (slot: { entityId: string; attribute?: string }) =>
  entityValues(context.hass, slot).map(({ value }) => value);

describe("tokenize", () => {
  it("places an opening with its whitespace control over both", () => {
    const tokens = tokenize(jinjaCharacters("{{- x }}", 0, undefined)!);
    expect(tokens[0]).toMatchObject({ value: "{{", from: 0, to: 3 });
    expect(tokens[1]).toMatchObject({ value: "x", from: 4, to: 5 });
  });
});

describe("valuePlaceAt", () => {
  it("finds the value of is_state and is_state_attr", () => {
    expect(place("{{ is_state('light.kitchen', '‸') }}")).toMatchObject({
      entityId: "light.kitchen",
      from: 30,
      close: "",
    });
    expect(
      place("{{ is_state_attr('climate.x', 'hvac_mode', 'he‸') }}"),
    ).toMatchObject({ entityId: "climate.x", attribute: "hvac_mode" });
  });

  it("finds a value in the list is_state takes", () => {
    expect(place("{{ is_state('light.x', ['on', '‸']) }}")).toMatchObject({
      entityId: "light.x",
    });
    expect(place("{{ is_state('light.x', ['‸']) }}")?.entityId).toBe("light.x");
    // `is_state_attr` takes no list.
    expect(place("{{ is_state_attr('light.x', 'a', ['‸']) }}")).toBeUndefined();
  });

  it("finds a value compared with states() or state_attr()", () => {
    for (const operator of ["==", "!="]) {
      expect(place(`{{ states('sensor.x') ${operator} '‸' }}`)?.entityId).toBe(
        "sensor.x",
      );
    }
    expect(
      place("{{ state_attr('climate.x', 'hvac_action') == '‸' }}"),
    ).toMatchObject({ entityId: "climate.x", attribute: "hvac_action" });
    expect(place("{{ states('sensor.x') in ['a', '‸'] }}")?.entityId).toBe(
      "sensor.x",
    );
    expect(place("{{ states('sensor.x') not in ('‸') }}")?.entityId).toBe(
      "sensor.x",
    );
  });

  it("finds a value compared with the states object", () => {
    expect(place("{{ states.light.x.state == '‸' }}")?.entityId).toBe(
      "light.x",
    );
    expect(
      place("{% if states.climate.x.attributes.preset_mode != '‸' %}"),
    ).toMatchObject({ entityId: "climate.x", attribute: "preset_mode" });
  });

  it("matches the quote that was opened", () => {
    expect(place('{{ is_state("light.x", "‸") }}')?.close).toBe("");
    expect(place('{{ is_state("light.x", "‸')?.close).toBe('"');
    expect(place("{{ is_state('light.x', 'o‸")?.close).toBe("'");
  });

  it("reads a template inside quoted YAML, with its escapes", () => {
    const single = "value_template: '{{ is_state(''light.x'', ''‸'') }}'";
    expect(place(single, true)).toMatchObject({
      entityId: "light.x",
      close: "",
      from: single.indexOf("‸"),
    });
    expect(
      place("value_template: '{{ is_state(''light.x'', ''‸", true)?.close,
    ).toBe("''");

    const double = String.raw`value_template: "{{ is_state(\"light.x\", \"‸\") }}"`;
    expect(place(double, true)?.close).toBe("");
    expect(
      place(String.raw`value_template: "{{ is_state(\"light.x\", \"‸`, true)
        ?.close,
    ).toBe(String.raw`\"`);

    expect(
      place(`value_template: "{{ is_state('light.x', '‸') }}"`, true),
    ).toMatchObject({ entityId: "light.x", plainYaml: false });
    expect(
      place("value_template: >\n  {{ is_state('light.x', '‸') }}", true)
        ?.plainYaml,
    ).toBe(true);
  });

  it("finds nothing where a YAML string ends inside the template", () => {
    expect(
      place("value_template: '{{ is_state('light.x', '‸') }}'", true),
    ).toBeUndefined();
    expect(
      place(`value_template: "{{ is_state("light.x", "‸") }}"`, true),
    ).toBeUndefined();
  });

  it("skips an escaped quote in a string before", () => {
    expect(
      place(String.raw`{{ 'it\'s' ~ is_state('light.x', '‸') }}`)?.entityId,
    ).toBe("light.x");
    expect(place(String.raw`{{ is_state('light.x', 'it\'‸') }}`)).toBe(
      undefined,
    );
  });

  it("finds nothing outside a value slot", () => {
    for (const marked of [
      "{{ is_state('‸') }}",
      "{{ is_state('light.x', 'on') ~ '‸' }}",
      "{{ state_attr('light.x', '‸') }}",
      "{{ states('light.x') == 3 }}‸",
      "{{ states('light.x') ~ '‸' }}",
      "{{ states('light.x') | lower == '‸' }}",
      "{{ states('light.x') == ['‸'] }}",
      "{{ is_state('light.x', 'on') }} is_state('light.x', '‸')",
      "{{ is_state('light.x', 'o‸n') }}",
      "{{ foo.is_state('light.x', '‸') }}",
      "{{ trigger.states.light.x.state == '‸' }}",
      "{{ states('light.x', rounded=true) == '‸' }}",
      "{{ is_state('light.x', ‸) }}",
      "{{ 'prefix_' ~ states('light.x') == '‸' }}",
      "{{ 1 + states.sensor.x.state == '‸' }}",
      "{{ states('weather.home') == 'clear‸-night' }}",
      "{{ is_state('weather.home', 'clear‸-night') }}",
      "{{ is_state('select.mode', 'Qui‸ mode') }}",
      "{{ is_state('select.mode', 'Qui‸, mode') }}",
      "{{ is_state('select.mode', 'a:‸ b') }}",
      "{{ is_state('select.mode', 'Qui‸ }} mode') }}",
    ]) {
      expect(place(marked), marked).toBeUndefined();
    }
  });

  it("finds a comparison that stands alone in the expression", () => {
    for (const marked of [
      "{% if x and states('light.x') == '‸' %}",
      "{{ (states('light.x') == '‸') }}",
      "{% set on = states.light.x.state == '‸' %}",
      "{{ not states('light.x') == '‸' }}",
      "{{- states('light.x') == '‸' }}",
      "{%+ if states.light.x.state == '‸' %}",
      "{{ is_state('light.x', '‸') }}",
    ]) {
      expect(place(marked), marked).toMatchObject({ entityId: "light.x" });
    }
  });

  it("finds nothing for an entity in a variable", () => {
    expect(place("{{ is_state(entity, '‸') }}")).toBeUndefined();
    expect(place("{{ states(entity) == '‸' }}")).toBeUndefined();
    expect(place("{{ is_state('Light.x', '‸') }}")).toBeUndefined();
  });

  it("finds nothing in raw blocks and comments", () => {
    expect(
      place("{% raw %}{{ is_state('light.x', '‸') }}{% endraw %}"),
    ).toBeUndefined();
    expect(place("{# {{ is_state('light.x', '‸') }} #}")).toBeUndefined();
    expect(place("{# is_state('light.x', '‸')")).toBeUndefined();
    expect(
      place("# value: {{ is_state('light.x', '‸') }}", true),
    ).toBeUndefined();
  });

  it("finds nothing where the template has its own states", () => {
    expect(
      place("{% set states = x %}{{ states('light.x') == '‸' }}"),
    ).toBeUndefined();
    expect(
      place(
        "{% macro is_state(a, b) %}{% endmacro %}{{ is_state('light.x', '‸') }}",
      ),
    ).toBeUndefined();
    expect(
      place(
        "is_state_attr: x\nvalue: \"{{ is_state_attr('light.x', 'a', '‸') }}\"",
        true,
      ),
    ).toBeUndefined();
  });
});

describe("entityValues", () => {
  it("offers on and off for a light, and the unavailable states last", () => {
    expect(entityValues(context.hass, { entityId: "light.kitchen" })).toEqual([
      { value: "on", label: "On" },
      { value: "off", label: "Off" },
      { value: "unavailable", label: "Unavailable", boost: -1 },
      { value: "unknown", label: "Unknown", boost: -1 },
    ]);
  });

  it("offers the modes a climate has, not every mode there is", () => {
    expect(values({ entityId: "climate.living_room" })).toEqual([
      "heat",
      "off",
      "unavailable",
      "unknown",
    ]);
  });

  it("offers the values of an attribute, from the entity itself", () => {
    expect(
      values({ entityId: "climate.living_room", attribute: "preset_mode" }),
    ).toEqual(["eco", "away"]);
    expect(values({ entityId: "light.kitchen", attribute: "effect" })).toEqual([
      "rainbow",
      "colorloop",
    ]);
    expect(
      entityValues(context.hass, {
        entityId: "climate.living_room",
        attribute: "hvac_action",
      })[0],
    ).toEqual({ value: "heating", label: "Heating" });
    expect(
      values({ entityId: "climate.living_room", attribute: "hvac_action" }),
    ).toContain("preheating");
  });

  it("offers nothing for an attribute the entity does not have", () => {
    expect(
      values({ entityId: "climate.living_room", attribute: "fan_mode" }),
    ).toEqual([]);
    expect(
      values({ entityId: "media_player.tv", attribute: "repeat" }),
    ).toEqual([]);
    expect(
      values({ entityId: "climate.living_room", attribute: "constructor" }),
    ).toEqual([]);
  });

  it("offers nothing for an entity Home Assistant does not have", () => {
    expect(values({ entityId: "light.nowhere" })).toEqual([]);
    expect(values({ entityId: "__proto__.x" })).toEqual([]);
  });

  it("offers the options of a select, and of an enum sensor only", () => {
    expect(values({ entityId: "select.mode" })).toContain("Loud");
    expect(values({ entityId: "sensor.washer" })).toEqual([
      "running",
      "idle",
      "unavailable",
      "unknown",
    ]);
    expect(values({ entityId: "sensor.season" })).toEqual([
      "winter",
      "unavailable",
      "unknown",
    ]);
  });

  it("leaves out a measurement the entity has now", () => {
    expect(values({ entityId: "sensor.temperature" })).toEqual([
      "unavailable",
      "unknown",
    ]);
  });

  it("offers nothing for an attribute named like the state's options", () => {
    expect(values({ entityId: "climate.living_room", attribute: "_" })).toEqual(
      [],
    );
  });

  it("keeps an option that looks like a number", () => {
    expect(values({ entityId: "select.speed" })).toEqual([
      "1",
      "2",
      "unavailable",
      "unknown",
    ]);
  });

  it("offers only the states a lock or an alarm supports", () => {
    expect(values({ entityId: "lock.front" })).not.toContain("open");
    expect(values({ entityId: "lock.back" })).toContain("open");

    const alarm = values({ entityId: "alarm_control_panel.house" });
    expect(alarm).toContain("armed_away");
    expect(alarm).toContain("triggered");
    expect(alarm).not.toContain("armed_home");
    expect(alarm).not.toContain("armed_night");
  });

  it("offers the zones a person can be in, not a passive one", () => {
    const person = values({ entityId: "person.frenck" });
    expect(person).toContain("Work");
    expect(person).not.toContain("Park");
    expect(person).not.toContain("0");
    expect(values({ entityId: "device_tracker.router" })).not.toContain("Work");
  });

  it("labels by the integration, then the device class, then the domain", () => {
    expect(
      entityValues(context.hass, { entityId: "binary_sensor.door" })[0],
    ).toEqual({ value: "off", label: "Closed" });
    expect(
      entityValues(context.hass, { entityId: "sensor.washer" })[0],
    ).toEqual({ value: "running", label: "Washing" });
  });
});

describe("valueCompletions", () => {
  it("shows the label, and writes the value with the quote it needs", () => {
    const found = valueCompletions(
      place("{{ is_state('light.kitchen', '‸")!,
      context,
    )!;
    expect(found.from).toBe(30);
    expect(found.options[0]).toEqual({
      label: "on On",
      displayLabel: "On",
      detail: "on",
      apply: "on'",
      boost: undefined,
      section: "👻 Spook",
    });
  });

  it("writes the value alone inside a pair of quotes", () => {
    const found = valueCompletions(
      place("{{ is_state('light.kitchen', '‸') }}")!,
      context,
    )!;
    expect(found.options.map(({ apply }) => apply)).toEqual([
      "on",
      "off",
      "unavailable",
      "unknown",
    ]);
  });

  it("leaves out a value that would need an escape, or break the YAML", () => {
    const labels = (marked: string, yaml: boolean) =>
      valueCompletions(place(marked, yaml)!, context)!.options.map(
        ({ label }) => label,
      );

    const quoted = labels(`value: "{{ is_state('select.mode', '‸') }}"`, true);
    expect(quoted).toContain("a: b");
    expect(quoted).not.toContain("it's");
    expect(quoted).not.toContain("{{ x }}");

    const plain = labels(
      "value: >\n  {{ is_state('select.mode', '‸') }}",
      true,
    );
    expect(plain).toContain("Quiet");
    expect(plain).not.toContain("a: b");
  });

  it("offers nothing for an unknown entity", () => {
    expect(
      valueCompletions(place("{{ is_state('light.nowhere', '‸') }}")!, context),
    ).toBeUndefined();
  });
});

describe("installStateValues", () => {
  const install = (on: boolean, mode = "jinja2") => {
    const override: ((completion: unknown) => Promise<unknown>)[] = [];
    // `autocompletion` provides a facet whose config holds `override`.
    const facet = {};
    const codemirror = { autocompletion: () => [{ facet }] };
    const state = {
      facet: () => ({ activateOnTyping: true, override }),
    };
    const editor = Object.assign(document.createElement("div"), { mode });
    const hass = {
      ...context.hass,
      loadBackendTranslation: vi.fn(() =>
        Promise.resolve(context.hass.localize),
      ),
    };

    installStateValues(editor, { state }, codemirror, {
      on: () => on,
      hass: () => hass as never,
      source: context.source,
    });

    const text = "{{ is_state('light.kitchen', '";
    const ask = () =>
      override[0]({
        state: { doc: { toString: () => text } },
        pos: text.length,
        explicit: false,
      });
    return { override, hass, ask };
  };

  it("adds a source next to Home Assistant's, and loads the labels", async () => {
    const { override, hass, ask } = install(true);
    expect(override).toHaveLength(1);

    const result = (await ask()) as { options: { label: string }[] };
    expect(result.options[0].label).toBe("on On");
    expect(hass.loadBackendTranslation).toHaveBeenCalledWith(
      "entity_component",
    );
  });

  it("offers nothing while switched off, or in another mode", async () => {
    expect(await install(false).ask()).toBeNull();
    expect(await install(true, "css").ask()).toBeNull();
  });
});
