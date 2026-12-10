import { describe, expect, it, vi } from "vitest";
import {
  installVariables,
  scopeAt,
  variableCompletions,
  variablePlaceAt,
} from "../src/code-editor/variables";

const context = {
  translate: (key: string) => `[${key.split(".").pop()}]`,
  stringKey: (key: string) => `component.spook.config_panel.code_editor.${key}`,
  source: "👻 Spook",
};

/** The labels offered at the `‸`, with their details, or undefined. */
const offered = (marked: string) => {
  const position = marked.indexOf("‸");
  const text = marked.replace("‸", "");
  const place = variablePlaceAt(text, position);
  const result = place && variableCompletions(place, text, context);
  return result?.options.map(({ label, detail }) =>
    detail ? `${label} ${detail}` : label,
  );
};

/** Only the labels. */
const labels = (marked: string) =>
  offered(marked)?.map((option) => option.split(" ")[0]);

/** An automation with these triggers, and these actions. */
const automation = (triggers: string, actions: string) =>
  `alias: Test
triggers:
${triggers}
actions:
${actions}`;

const STATE_TRIGGER = `  - trigger: state
    entity_id: light.kitchen`;

describe("trigger", () => {
  it("offers the fields of the trigger type, and the ones every trigger has", () => {
    expect(
      offered(
        automation(
          STATE_TRIGGER,
          `  - action: notify.notify
    data:
      message: "{{ trigger.‸ }}"`,
        ),
      ),
    ).toEqual([
      "id [every_trigger]",
      "idx [every_trigger]",
      "alias [every_trigger]",
      "platform [every_trigger]",
      "entity_id state",
      "from_state state",
      "to_state state",
      "for state",
      "attribute state",
      "description state",
    ]);
  });

  it("offers the union of several types, saying which sets what", () => {
    const options = offered(
      automation(
        `${STATE_TRIGGER}
  - trigger: numeric_state
    entity_id: sensor.x
    above: 5
  - platform: mqtt
    topic: some/topic`,
        `  - action: notify.notify
    data:
      message: "{{ trigger.‸ }}"`,
      ),
    );
    expect(options).toContain("entity_id state, numeric_state");
    expect(options).toContain("above numeric_state");
    expect(options).toContain("payload_json mqtt");
    expect(options).toContain("attribute state");
    expect(options).toContain("description state, numeric_state, mqtt");
  });

  it("offers only what every trigger has for an unknown type", () => {
    for (const type of [
      "device",
      "light.turned_on",
      "my_custom",
      "'{{ x }}'",
    ]) {
      expect(
        labels(
          automation(
            `  - trigger: ${type}`,
            `  - action: notify.notify
    data:
      message: "{{ trigger.‸ }}"`,
          ),
        ),
      ).toEqual(["id", "idx", "alias", "platform"]);
    }
  });

  it("reads the triggers of a merged list, and skips disabled ones", () => {
    const options = labels(
      automation(
        `  - triggers:
      - trigger: time_pattern
        minutes: 5
  - trigger: webhook
    webhook_id: x
    enabled: false`,
        `  - action: notify.notify
    data:
      message: "{{ trigger.‸ }}"`,
      ),
    );
    expect(options).toContain("now");
    expect(options).not.toContain("webhook_id");
  });

  it("reads the old way of writing an automation", () => {
    expect(
      labels(`trigger:
  - platform: sun
    event: sunset
condition: []
action:
  - service: notify.notify
    data:
      message: "{{ trigger.o‸ }}"
`),
    ).toContain("offset");
  });

  it("offers the fields of a state object", () => {
    const text = automation(
      STATE_TRIGGER,
      `  - action: notify.notify
    data:
      message: "{{ trigger.to_state.‸ }}"`,
    );
    expect(labels(text)).toEqual([
      "state",
      "attributes",
      "entity_id",
      "domain",
      "object_id",
      "name",
      "last_changed",
      "last_updated",
      "last_reported",
      "context",
    ]);
    expect(labels(text.replace("to_state.", "from_state.context."))).toEqual([
      "id",
      "parent_id",
      "user_id",
    ]);
  });

  it("offers no state object a trigger type does not have", () => {
    expect(
      offered(
        automation(
          `  - trigger: time_pattern
    minutes: 5`,
          `  - action: notify.notify
    data:
      message: "{{ trigger.to_state.‸ }}"`,
        ),
      ),
    ).toBeUndefined();
    expect(
      offered(
        automation(
          STATE_TRIGGER,
          `  - action: notify.notify
    data:
      message: "{{ trigger.to_state.attributes.‸ }}"`,
        ),
      ),
    ).toBeUndefined();
  });

  it("offers trigger in the conditions and the variables, not in the triggers", () => {
    const text = `triggers:
  - trigger: template
    value_template: "{{ ‸ }}"
conditions:
  - condition: template
    value_template: "{{ trigger.‸ }}"
variables:
  a: "{{ trigger.‸ }}"
actions: []
`;
    const at = (number: number) => {
      const parts = text.split("‸");
      const marked =
        parts.slice(0, number + 1).join("") +
        "‸" +
        parts.slice(number + 1).join("");
      return marked;
    };
    expect(labels(at(1))).toContain("from_state");
    expect(labels(at(2))).toContain("from_state");
    // In the triggers, `this`, never `trigger`.
    expect(labels(at(0).replace("{{ ‸", "{{ t‸"))).toEqual(["this"]);
  });

  it("offers the trigger of its own in a trigger's variables", () => {
    expect(
      labels(`triggers:
  - trigger: mqtt
    topic: x
    variables:
      room: "{{ trigger.‸ }}"
actions: []
`),
    ).toContain("payload");
  });

  it("offers the trigger of its own in the variables of a merged list", () => {
    const options = offered(`triggers:
  - triggers:
      - trigger: mqtt
        topic: x
        variables:
          room: kitchen
          floor: "{{ x‸ }}"
actions: []
`);
    expect(options).toEqual(["trigger [trigger]", "room [variable]"]);

    const fields = labels(`triggers:
  - triggers:
      - trigger: mqtt
        topic: x
        variables:
          room: "{{ trigger.‸ }}"
actions: []
`);
    expect(fields).toContain("payload");
  });

  it("offers the trigger of its own in the variables of a single trigger", () => {
    const text = `trigger:
  platform: mqtt
  topic: x
  variables:
    room: "{{ x‸ }}"
action: []
`;
    expect(offered(text)).toEqual(["trigger [trigger]"]);
    expect(labels(text.replace("{{ x‸", "{{ trigger.‸"))).toContain("payload");
  });
});

describe("this", () => {
  it("offers the fields of the automation's own state, as a dictionary", () => {
    expect(
      labels(
        automation(
          STATE_TRIGGER,
          `  - action: notify.notify
    data:
      message: "{{ this.‸ }}"`,
        ),
      ),
    ).toEqual([
      "state",
      "attributes",
      "entity_id",
      "last_changed",
      "last_updated",
      "last_reported",
      "context",
    ]);
  });

  it("is there in a script, and in the triggers", () => {
    expect(
      labels(`sequence:
  - action: notify.notify
    data:
      message: "{{ this.co‸ }}"
`),
    ).toContain("context");
    expect(
      labels(`triggers:
  - trigger: template
    value_template: "{{ this.‸ }}"
actions: []
`),
    ).toContain("state");
  });
});

describe("repeat", () => {
  const repeat = (kind: string, inside: string) =>
    automation(
      STATE_TRIGGER,
      `  - repeat:
      ${kind}
      sequence:
        - action: notify.notify
          data:
            message: "${inside}"`,
    );

  it("offers what each kind of repeat sets", () => {
    expect(labels(repeat("count: 3", "{{ repeat.‸ }}"))).toEqual([
      "index",
      "first",
      "last",
    ]);
    expect(labels(repeat("for_each: [a, b]", "{{ repeat.‸ }}"))).toEqual([
      "index",
      "first",
      "last",
      "item",
    ]);
    expect(
      labels(
        repeat(
          "while:\n        - condition: state\n          entity_id: light.x\n          state: 'on'",
          "{{ repeat.‸ }}",
        ),
      ),
    ).toEqual(["index", "first"]);
  });

  it("offers repeat in its while and until conditions", () => {
    expect(
      labels(
        automation(
          STATE_TRIGGER,
          `  - repeat:
      sequence:
        - delay: 1
      until:
        - condition: template
          value_template: "{{ repeat.‸ }}"`,
        ),
      ),
    ).toEqual(["index", "first"]);
  });

  it("offers nothing outside a repeat, or in its count", () => {
    expect(
      offered(
        automation(
          STATE_TRIGGER,
          `  - repeat:
      count: 2
      sequence:
        - delay: 1
  - action: notify.notify
    data:
      message: "{{ repeat.‸ }}"`,
        ),
      ),
    ).toBeUndefined();
    expect(
      offered(
        automation(
          STATE_TRIGGER,
          `  - repeat:
      count: "{{ repeat.‸ }}"
      sequence:
        - delay: 1`,
        ),
      ),
    ).toBeUndefined();
  });

  it("offers the innermost repeat", () => {
    expect(
      labels(
        automation(
          STATE_TRIGGER,
          `  - repeat:
      for_each: [a, b]
      sequence:
        - repeat:
            count: 2
            sequence:
              - action: notify.notify
                data:
                  message: "{{ repeat.‸ }}"`,
        ),
      ),
    ).toEqual(["index", "first", "last"]);
  });

  it("offers the repeat around in the count of one inside it", () => {
    expect(
      labels(
        automation(
          STATE_TRIGGER,
          `  - repeat:
      for_each: [a, b]
      sequence:
        - repeat:
            count: "{{ repeat.‸ }}"
            sequence:
              - delay: 1`,
        ),
      ),
    ).toEqual(["index", "first", "last", "item"]);
  });
});

describe("wait", () => {
  it("offers what a wait template sets, after it", () => {
    expect(
      labels(
        automation(
          STATE_TRIGGER,
          `  - wait_template: "{{ is_state('light.x', 'on') }}"
    timeout: 10
  - action: notify.notify
    data:
      message: "{{ wait.‸ }}"`,
        ),
      ),
    ).toEqual(["completed", "remaining"]);
  });

  it("offers the trigger of a wait for a trigger, with its own fields", () => {
    const text = automation(
      STATE_TRIGGER,
      `  - wait_for_trigger:
      - trigger: mqtt
        topic: x
  - action: notify.notify
    data:
      message: "{{ wait.‸ }}"`,
    );
    expect(labels(text)).toEqual(["completed", "remaining", "trigger"]);

    const fields = labels(text.replace("wait.", "wait.trigger."));
    expect(fields).toContain("payload");
    expect(fields).not.toContain("from_state");
  });

  it("offers nothing before a wait", () => {
    expect(
      offered(
        automation(
          STATE_TRIGGER,
          `  - action: notify.notify
    data:
      message: "{{ wait.‸ }}"
  - wait_template: "{{ true }}"`,
        ),
      ),
    ).toBeUndefined();
  });

  it("keeps a wait of a sequence around, into a nested one", () => {
    expect(
      labels(
        automation(
          STATE_TRIGGER,
          `  - wait_template: "{{ true }}"
  - if:
      - condition: state
        entity_id: light.x
        state: "on"
    then:
      - action: notify.notify
        data:
          message: "{{ wait.‸ }}"`,
        ),
      ),
    ).toEqual(["completed", "remaining"]);
  });

  it("does not trust a wait nested in a branch before", () => {
    expect(
      offered(
        automation(
          STATE_TRIGGER,
          `  - if:
      - condition: state
        entity_id: light.x
        state: "on"
    then:
      - wait_template: "{{ true }}"
  - action: notify.notify
    data:
      message: "{{ wait.‸ }}"`,
        ),
      ),
    ).toBeUndefined();

    // A wait for a trigger, then one in a branch: no `wait.trigger`.
    expect(
      labels(
        automation(
          STATE_TRIGGER,
          `  - wait_for_trigger:
      - trigger: mqtt
        topic: x
  - if:
      - condition: state
        entity_id: light.x
        state: "on"
    then:
      - wait_template: "{{ true }}"
  - action: notify.notify
    data:
      message: "{{ wait.‸ }}"`,
        ),
      ),
    ).toEqual(["completed", "remaining"]);
  });
});

describe("variables in scope", () => {
  it("offers the variables of the automation, and of the steps before", () => {
    expect(
      offered(`triggers:
  - trigger: state
    entity_id: light.x
variables:
  room: kitchen
actions:
  - variables:
      level: 5
  - action: weather.get_forecasts
    target:
      entity_id: weather.home
    data:
      type: daily
    response_variable: forecast
  - action: notify.notify
    data:
      message: "{{ fo‸ }}"
`),
    ).toEqual([
      "trigger [trigger]",
      "this [this_automation]",
      "room [variable]",
      "level [variable]",
      "forecast [response]",
    ]);
  });

  it("offers a response only after its step", () => {
    const text = (inStep: string, after: string) => `sequence:
  - action: weather.get_forecasts
    data:
      message: "${inStep}"
    response_variable: forecast
  - action: notify.notify
    data:
      message: "${after}"
`;
    expect(labels(text("{{ fo‸ }}", "x"))).not.toContain("forecast");
    expect(labels(text("x", "{{ fo‸ }}"))).toContain("forecast");
  });

  it("offers a variable above in the same variables, not one below", () => {
    const options = labels(`sequence:
  - variables:
      first: 1
      second: "{{ fi‸ }}"
      third: 3
`);
    expect(options).toContain("first");
    expect(options).not.toContain("second");
    expect(options).not.toContain("third");
  });

  it("offers the fields of a script", () => {
    expect(
      offered(`fields:
  who:
    selector:
      text:
sequence:
  - action: notify.notify
    data:
      message: "{{ wh‸ }}"
`),
    ).toEqual(["this [this_script]", "who [field]"]);
  });

  it("offers nothing of another branch of a parallel", () => {
    const options = labels(
      automation(
        STATE_TRIGGER,
        `  - variables:
      before: 1
  - parallel:
      - variables:
          other: 2
      - sequence:
          - variables:
              mine: 3
          - action: notify.notify
            data:
              message: "{{ m‸ }}"`,
      ),
    );
    expect(options).toContain("before");
    expect(options).toContain("mine");
    expect(options).not.toContain("other");
  });

  it("offers nothing set in a branch of a choose before", () => {
    const options = labels(
      automation(
        STATE_TRIGGER,
        `  - choose:
      - conditions:
          - condition: state
            entity_id: light.x
            state: "on"
        sequence:
          - variables:
              chosen: 1
    default:
      - variables:
          fallback: 1
  - action: notify.notify
    data:
      message: "{{ c‸ }}"`,
      ),
    );
    expect(options).not.toContain("chosen");
    expect(options).not.toContain("fallback");
  });

  it("offers the variables before in an option of a choose", () => {
    const options = labels(
      automation(
        STATE_TRIGGER,
        `  - choose:
      - conditions:
          - condition: state
            entity_id: light.x
            state: "on"
        sequence:
          - variables:
              chosen: 1
          - action: notify.notify
            data:
              message: "{{ c‸ }}"`,
      ),
    );
    expect(options).toContain("chosen");
  });

  it("offers what a sequence step before leaves behind", () => {
    const text = automation(
      STATE_TRIGGER,
      `  - sequence:
      - variables:
          inner: 1
      - action: weather.get_forecasts
        target:
          entity_id: weather.home
        data:
          type: daily
        response_variable: forecast
      - wait_template: "{{ true }}"
      - variables:
          skipped: 1
        enabled: false
      - if:
          - condition: state
            entity_id: light.x
            state: "on"
        then:
          - variables:
              branched: 1
  - action: notify.notify
    data:
      message: "{{ ‸ }}"`,
    ).replace("{{ ‸ }}", "{{ x‸ }}");
    const options = offered(text);
    expect(options).toContain("inner [variable]");
    expect(options).toContain("forecast [response]");
    expect(options).toContain("wait [wait]");
    expect(options).not.toContain("skipped [variable]");
    expect(options).not.toContain("branched [variable]");
  });

  it("skips a disabled step", () => {
    expect(
      labels(
        automation(
          STATE_TRIGGER,
          `  - variables:
      off: 1
    enabled: false
  - action: notify.notify
    data:
      message: "{{ o‸ }}"`,
        ),
      ),
    ).not.toContain("off");
  });

  it("offers trigger variables in the triggers, the conditions and the actions", () => {
    const text = (
      inTriggers: string,
      inConditions: string,
      inActions: string,
    ) => `trigger_variables:
  topic: some/topic
  shared: 1
variables:
  shared: 2
triggers:
  - trigger: mqtt
    topic: "${inTriggers}"
conditions:
  - condition: template
    value_template: "${inConditions}"
actions:
  - action: notify.notify
    data:
      message: "${inActions}"
`;
    expect(offered(text("{{ to‸ }}", "x", "x"))).toEqual([
      "this [this_automation]",
      "topic [variable]",
      "shared [variable]",
    ]);
    expect(labels(text("x", "{{ to‸ }}", "x"))).toContain("topic");

    // Once, where the variables have the same name.
    const options = labels(text("x", "x", "{{ to‸ }}"));
    expect(options).toContain("topic");
    expect(options?.filter((name) => name === "shared")).toHaveLength(1);
  });
});

describe("variablePlaceAt", () => {
  const ACTION = (message: string) =>
    automation(
      STATE_TRIGGER,
      `  - action: notify.notify
    data:
      message: ${message}`,
    );

  it("reads a template in a block of text, and in a statement", () => {
    expect(
      labels(
        automation(
          STATE_TRIGGER,
          `  - action: notify.notify
    data:
      message: >
        Hello
        {{ trigger.to_state.na‸ }}`,
        ),
      ),
    ).toContain("name");
    expect(labels(ACTION(`"{% if trigger.‸ %}"`))).toContain("to_state");
    expect(labels(ACTION(`"{% for x in trigger.‸ %}"`))).toContain("to_state");
  });

  it("reads a template in single quotes", () => {
    expect(labels(ACTION(`'{{ trigger.to_state.‸ }}'`))).toContain("state");
  });

  it("offers nothing in a comment, a raw block, a string or a key", () => {
    for (const message of [
      `"{# trigger.‸ #}"`,
      `"{% raw %}{{ trigger.‸ }}{% endraw %}"`,
      `"{{ 'trigger.‸' }}"`,
      `x # "{{ trigger.‸ }}"`,
    ]) {
      expect(offered(ACTION(message)), message).toBeUndefined();
    }
    expect(
      offered(
        automation(
          STATE_TRIGGER,
          `  - action: notify.notify
    data:
      "{{ trigger.‸ }}": x`,
        ),
      ),
    ).toBeUndefined();
  });

  it("offers nothing where the template makes its own name", () => {
    for (const message of [
      `"{% set trigger = 5 %}{{ trigger.‸ }}"`,
      `"{% for trigger in [1] %}{{ trigger.‸ }}{% endfor %}"`,
      `"{% set tr‸ %}"`,
      `"{% for tr‸ in [1] %}"`,
      `"{% macro tr‸() %}"`,
    ]) {
      expect(offered(ACTION(message)), message).toBeUndefined();
    }
  });

  it("reads a name made by the template only in its own value, before the place", () => {
    const text = (other: string, own: string) =>
      automation(
        STATE_TRIGGER,
        `  - action: notify.notify
    data:
      message: "${other}"
  # "{% set trigger = 1 %}"
  - action: notify.notify
    data:
      message: >
        ${own}`,
      );

    // In another value, or in a comment of the YAML: no matter.
    expect(labels(text("{% set trigger = 1 %}", "{{ trigger.‸ }}"))).toContain(
      "to_state",
    );

    // Earlier in the same value: that one is meant.
    expect(
      offered(text("x", "{% set trigger = 1 %} {{ trigger.‸ }}")),
    ).toBeUndefined();
  });

  it("offers nothing where a variable of the draft has the name", () => {
    expect(
      offered(`variables:
  trigger: 5
triggers:
  - trigger: state
    entity_id: light.x
actions:
  - action: notify.notify
    data:
      message: "{{ trigger.‸ }}"
`),
    ).toBeUndefined();
  });

  it("offers nothing after a filter, a test, another object or a call", () => {
    for (const message of [
      `"{{ x | tri‸ }}"`,
      `"{{ x is tri‸ }}"`,
      `"{{ states.trigger.‸ }}"`,
      `"{{ foo().trigger.‸ }}"`,
      `"{{ x.‸ }}"`,
    ]) {
      expect(offered(ACTION(message)), message).toBeUndefined();
    }
  });

  it("offers nothing outside an automation or a script", () => {
    expect(
      offered(`type: markdown
content: "{{ trigger.‸ }}"
`),
    ).toBeUndefined();
    expect(offered(`{{ trigger.‸ }}`)).toBeUndefined();
    expect(
      offered(`use_blueprint:
  path: x.yaml
  input:
    message: "{{ trigger.‸ }}"
`),
    ).toBeUndefined();
  });

  it("offers nothing in the alias, or outside a template", () => {
    // The same draft offers in an action: it is the alias that says no,
    // not a draft Spook cannot read.
    const draft = (alias: string, message: string) =>
      automation(
        STATE_TRIGGER,
        `  - action: notify.notify
    data:
      message: "{{ ${message} }}"`,
      ).replace("alias: Test", `alias: "{{ ${alias} }}"`);
    expect(labels(draft("x", "trigger.‸"))).toContain("entity_id");
    expect(labels(draft("trigger.‸", "x"))).toBeUndefined();
    expect(offered(ACTION("trigger.‸"))).toBeUndefined();
  });
});

describe("scopeAt", () => {
  it("reads nothing from a list at the top", () => {
    const text = `- triggers: []
  actions:
    - action: notify.notify
      data:
        message: "{{ x }}"
`;
    expect(scopeAt(text, text.indexOf("{{"))).toBeUndefined();
  });
});

describe("installVariables", () => {
  const SCRIPT = `sequence:
  - action: notify.notify
    data:
      message: "{{ this.`;

  const install = (
    on: boolean,
    mode = "yaml",
    path = "/config/script/edit/1",
    text = SCRIPT,
  ) => {
    history.replaceState(null, "", path);
    const override: ((completion: unknown) => Promise<unknown>)[] = [];
    // `autocompletion` provides a facet whose config holds `override`.
    const facet = {};
    const codemirror = { autocompletion: () => [{ facet }] };
    const state = {
      facet: () => ({ activateOnTyping: true, override }),
    };
    const editor = Object.assign(document.createElement("div"), { mode });
    const strings = vi.fn(() => Promise.resolve(context.translate));

    installVariables(editor, { state }, codemirror, {
      on: () => on,
      strings,
      stringKey: context.stringKey,
      source: context.source,
    });

    const ask = (position = text.length) =>
      override[0]({
        state: { doc: { toString: () => text } },
        pos: position,
        explicit: false,
      });
    return { override, ask, editor, strings };
  };

  it("adds a source next to Home Assistant's, marked with the ghost", async () => {
    const { override, ask } = install(true);
    expect(override).toHaveLength(1);

    const result = (await ask()) as {
      options: { label: string; section: string }[];
    };
    expect(result.options[0]).toMatchObject({
      label: "state",
      section: "👻 Spook",
    });
  });

  it("offers nothing while switched off, or outside YAML", async () => {
    expect(await install(false).ask()).toBeNull();
    expect(await install(true, "jinja2").ask()).toBeNull();
  });

  it("offers only in the editor of the kind of draft", async () => {
    // A script draft anywhere else, like a helper, or the automation
    // editor, is no script being edited.
    expect(await install(true, "yaml", "/config/helpers").ask()).toBeNull();
    expect(
      await install(true, "yaml", "/config/automation/edit/1").ask(),
    ).toBeNull();
    expect(await install(true, "yaml", "/").ask()).toBeNull();
    expect(
      await install(true, "yaml", "/config/script/edit/1").ask(),
    ).not.toBeNull();
  });

  it("offers nothing when the mode changed while the strings loaded", async () => {
    const installed = install(true);
    installed.strings.mockImplementation(() => {
      installed.editor.mode = "jinja2";
      return Promise.resolve(context.translate);
    });
    expect(await installed.ask()).toBeNull();
  });

  it("replaces the whole name when the cursor is in the middle of it", async () => {
    const text = `${SCRIPT}state }}"`;
    const position = SCRIPT.length + "st".length;
    const result = (await install(true, "yaml", undefined, text).ask(
      position,
    )) as { from: number; to: number; options: { label: string }[] };

    expect(result.from).toBe(SCRIPT.length);
    expect(result.to).toBe(SCRIPT.length + "state".length);
    expect(result.options.map(({ label }) => label)).toContain("state");
  });
});

describe("what core sets again on the way", () => {
  const MQTT_WAIT = `  - wait_for_trigger:
      - trigger: mqtt
        topic: doorbell`;

  it("counts a nested sequence only up to its first condition", () => {
    const script = (rest: string, typed: string) => `sequence:
${MQTT_WAIT}
  - sequence:
      - variables:
          sure: 1
      - condition: template
        value_template: "{{ is_state('light.kitchen', 'on') }}"
      - variables:
          maybe: 2
${rest}
  - action: notify.notify
    data:
      message: "{{ ${typed} }}"`;

    const names = labels(script("", "x‸"));
    expect(names).toContain("sure");
    expect(names).not.toContain("maybe");

    // A wait after the condition may have run, or not.
    expect(labels(script("", "wait.‸"))).toContain("trigger");
    expect(
      labels(script(`      - wait_template: "{{ true }}"`, "wait.‸")),
    ).toEqual(["completed", "remaining"]);
  });

  it("offers only what a wait template sets in its own template", () => {
    expect(
      labels(`sequence:
${MQTT_WAIT}
  - wait_template: "{{ wait.‸ }}"`),
    ).toEqual(["completed", "remaining"]);
    expect(
      labels(`sequence:
${MQTT_WAIT}
  - wait_template: "{{ is_state('light.kitchen', 'on') }}"
    timeout: "{{ wait.‸ }}"`),
    ).toContain("trigger");
  });

  it("drops the trigger of the wait before a repeat whose body waits", () => {
    const repeat = (body: string) => `sequence:
${MQTT_WAIT}
  - repeat:
      sequence:
        - ${body}
      until:
        - condition: template
          value_template: "{{ wait.‸ }}"`;
    expect(labels(repeat("delay: 1"))).toContain("trigger");
    expect(labels(repeat(`wait_template: "{{ true }}"`))).toEqual([
      "completed",
      "remaining",
    ]);
  });

  it("offers only the firing trigger in the variables of a wait trigger", () => {
    const draft = (typed: string) =>
      automation(
        STATE_TRIGGER,
        `  - variables:
      outer: 1
  - wait_for_trigger:
      - trigger: mqtt
        topic: doorbell
        variables:
          first: "{{ trigger.payload }}"
          second: "{{ ${typed} }}"`,
      );
    expect(offered(draft("x‸"))).toEqual([
      "trigger [trigger]",
      "first [variable]",
    ]);
    const fields = labels(draft("trigger.‸"));
    expect(fields).toContain("payload");
    expect(fields).not.toContain("to_state");
  });

  it("reads a name made by a block set, filtered or not", () => {
    for (const set of [
      "{% set trigger %}text{% endset %}",
      "{% set trigger | upper %}text{% endset %}",
      "{%- set trigger -%}text{%- endset -%}",
    ]) {
      expect(
        offered(
          automation(
            STATE_TRIGGER,
            `  - action: notify.notify
    data:
      message: "${set}{{ trigger.‸ }}"`,
          ),
        ),
      ).toBeUndefined();
    }
  });
});
