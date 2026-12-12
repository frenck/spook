import { afterEach, describe, expect, it } from "vitest";
import { installVariables } from "../src/code-editor/variables";
import { visualDraft, writeDraft } from "../src/code-editor/visual-draft";

type Path = (string | number)[];

/** What the draft holds at a path. */
const at = (config: unknown, path: Path): unknown =>
  path.reduce<unknown>(
    (value, segment) => (value as Record<string | number, unknown>)[segment],
    config,
  );

/** The elements around the editor of a template condition, from the panel in. */
const CONDITION = [
  "ha-automation-sidebar-condition",
  "ha-automation-sidebar-card",
  "ha-automation-condition-editor",
  "ha-automation-condition-template",
  "ha-form",
  { name: "ha-selector", field: "value_template" },
  "ha-selector-template",
];

/** The ones around an editor with the YAML of a whole action. */
const ACTION_YAML = [
  "ha-automation-sidebar-action",
  "ha-automation-sidebar-card",
  "ha-automation-action-editor",
  "ha-yaml-editor",
];

interface Setup {
  kind?: "automation" | "script" | "blueprint";
  /** The path of the row that is open. */
  path?: Path;
  type?: "action" | "condition" | "trigger" | "option";
  /** The elements between the panel and the editor. */
  elements?: (string | { name: string; field: string })[];
  mode?: string;
  /** Between the editor of the draft and the panel: a sheet when narrow. */
  narrow?: boolean;
  /** What the panel edits, when that is not what is at the path. */
  inPanel?: unknown;
  rowRegistry?: unknown;
}

/** An editor in the side panel of the visual editor, like on the page. */
function page(config: unknown, setup: Setup = {}) {
  const { kind = "automation", path = ["actions", 0], type = "action" } = setup;
  const inPanel = "inPanel" in setup ? setup.inPanel : at(config, path);

  const draftEditor = Object.assign(
    document.createElement(
      kind === "blueprint"
        ? "blueprint-automation-editor"
        : `manual-${kind}-editor`,
    ),
    {
      config,
      rowRegistry:
        "rowRegistry" in setup
          ? setup.rowRegistry
          : { selectedPath: () => path },
    },
  );
  document.body.append(draftEditor);

  let inside: Element = draftEditor;
  const enter = (name: string) => {
    const element = document.createElement(name);
    inside.attachShadow({ mode: "open" }).append(element);
    inside = element;
    return element;
  };

  Object.assign(enter("ha-automation-sidebar"), {
    config: { type, config: type === "action" ? { action: inPanel } : inPanel },
  });
  if (setup.narrow) {
    enter("ha-snap-bottom-sheet");
  }
  for (const element of setup.elements ?? CONDITION) {
    if (typeof element === "string") {
      enter(element);
    } else {
      Object.assign(enter(element.name), { name: element.field });
    }
  }
  return Object.assign(enter("ha-code-editor"), {
    mode: setup.mode ?? "jinja2",
  });
}

/** The labels offered at the `‸` in an editor. */
async function offered(editor: HTMLElement, marked: string) {
  const override: ((completion: unknown) => Promise<unknown>)[] = [];
  const codemirror = { autocompletion: () => [{ facet: {} }] };
  const state = { facet: () => ({ activateOnTyping: true, override }) };
  installVariables(editor, { state }, codemirror, {
    on: () => true,
    strings: () => Promise.resolve(() => ""),
    stringKey: (key) => key,
    source: "👻 Spook",
  });

  const position = marked.indexOf("‸");
  const text = marked.replace("‸", "");
  const result = (await override[0]({
    state: { doc: { toString: () => text } },
    pos: position,
  })) as { from: number; to: number; options: { label: string }[] } | null;
  return (
    result && {
      labels: result.options.map(({ label }) => label),
      typed: text.slice(result.from, result.to),
    }
  );
}

const labels = async (editor: HTMLElement, marked: string) =>
  (await offered(editor, marked))?.labels;

const template = (value = "{{ true }}") => ({
  condition: "template",
  value_template: value,
});

const TRIGGERS = [
  { trigger: "mqtt", topic: "doorbell" },
  { trigger: "template", value_template: "{{ true }}" },
];

const automation = (actions: unknown[], more = {}) => ({
  alias: "Test: a {{ name }}",
  triggers: TRIGGERS,
  conditions: [template()],
  actions,
  ...more,
});

afterEach(() => {
  document.body.replaceChildren();
});

describe("a template in the visual automation editor", () => {
  it.each([false, true])(
    "offers the fields of the triggers of the draft, narrow: %s",
    async (narrow) => {
      const editor = page(automation([template()]), { narrow });

      const trigger = await labels(editor, "{{ trigger.‸ }}");
      expect(trigger).toContain("topic");
      expect(trigger).toContain("to_state");
      expect(await labels(editor, "{{ this.‸ }}")).toContain("attributes");
    },
  );

  it("offers the variables of the whole automation, and of the steps before", async () => {
    const config = automation(
      [
        { variables: { before: 1 } },
        {
          action: "calendar.get_events",
          response_variable: "agenda",
        },
        template(),
        { variables: { after: 1 } },
      ],
      { variables: { everywhere: 1 } },
    );
    const names = await labels(page(config, { path: ["actions", 2] }), "{{ x‸");

    expect(names).toEqual(
      expect.arrayContaining(["trigger", "everywhere", "before", "agenda"]),
    );
    expect(names).not.toContain("after");
    expect(names).not.toContain("wait");
  });

  it("replaces the whole name, at its place in the template", async () => {
    const editor = page(automation([template()]));
    expect(
      (await offered(editor, "{{ 1 }}\n{{ trigger.to‸pic }}"))?.typed,
    ).toBe("topic");
  });

  it("takes a `#` in the template for text, not for a comment of YAML", async () => {
    const editor = page(automation([template()]));
    expect(await labels(editor, "color: # {{ trigger.‸ }}")).toContain("topic");
  });

  it("knows a step deep in the draft", async () => {
    const step = template();
    const config = automation([
      { wait_for_trigger: [{ trigger: "tag", tag_id: "a" }] },
      {
        // A single step, not in a list, the way Home Assistant takes it too.
        choose: {
          conditions: [template()],
          sequence: [{ repeat: { for_each: [1], sequence: [step] } }],
        },
      },
    ]);
    const path = ["actions", 1, "choose", 0, "sequence", 0, "repeat"];
    const editor = page(config, {
      path: [...path, "sequence", 0],
      inPanel: step,
    });

    expect(await labels(editor, "{{ repeat.‸ }}")).toContain("item");
    expect(await labels(editor, "{{ wait.‸ }}")).toContain("trigger");
  });

  it("never mixes up two equal steps", async () => {
    const config = automation([
      template(),
      { variables: { between: 1 } },
      template(),
    ]);
    expect(
      await labels(page(config, { path: ["actions", 0] }), "{{ x‸"),
    ).not.toContain("between");
    expect(
      await labels(page(config, { path: ["actions", 2] }), "{{ x‸"),
    ).toContain("between");
  });

  it("offers only what every step reads when the step is not sure", async () => {
    const config = automation(
      [
        { wait_template: "{{ true }}" },
        { variables: { before: 1 } },
        { repeat: { count: 2, sequence: [template()] } },
      ],
      { variables: { everywhere: 1 } },
    );
    const path = ["actions", 2, "repeat", "sequence", 0];
    const unsure: Setup[] = [
      // The panel edits another object than the draft holds there.
      { path, inPanel: template() },
      // Home Assistant no longer says which row is open, or says nothing.
      { path, rowRegistry: undefined },
      { path, rowRegistry: {} },
      { path, rowRegistry: { selectedPath: () => undefined } },
      { path, rowRegistry: { selectedPath: () => ["actions", 9] } },
    ];

    for (const setup of unsure) {
      const editor = page(config, setup);
      expect(await labels(editor, "{{ trigger.‸ }}")).toContain("topic");
      expect(await labels(editor, "{{ repeat.‸ }}")).toBeUndefined();
      expect(await labels(editor, "{{ wait.‸ }}")).toBeUndefined();

      const names = await labels(editor, "{{ x‸");
      expect(names).toContain("everywhere");
      expect(names).not.toContain("before");
      document.body.replaceChildren();
    }
  });

  it("offers no `trigger` in a trigger, sure which one or not", async () => {
    const config = automation([]);
    const trigger: Setup = { path: ["triggers", 1], type: "trigger" };

    const sure = page(config, trigger);
    expect(await labels(sure, "{{ trigger.‸ }}")).toBeUndefined();
    expect(await labels(sure, "{{ this.‸ }}")).toContain("state");

    const unsure = page(config, { ...trigger, rowRegistry: undefined });
    expect(await labels(unsure, "{{ trigger.‸ }}")).toBeUndefined();
    expect(await labels(unsure, "{{ this.‸ }}")).toBeUndefined();
  });

  it("offers `wait` in the template of a wait, not in its timeout", async () => {
    const around = (field: string) => [
      "ha-automation-sidebar-action",
      "ha-automation-action-editor",
      "ha-automation-action-wait_template",
      "ha-form",
      { name: "ha-selector", field },
    ];
    const config = automation([{ wait_template: "", timeout: "" }]);

    expect(
      await labels(
        page(config, { elements: around("wait_template") }),
        "{{ wait.‸ }}",
      ),
    ).toEqual(["completed", "remaining"]);
    expect(
      await labels(
        page(config, { elements: around("timeout") }),
        "{{ wait.‸ }}",
      ),
    ).toBeUndefined();
  });

  it("offers nothing for an automation from a blueprint", async () => {
    const editor = page(automation([template()]), { kind: "blueprint" });
    expect(await labels(editor, "{{ trigger.‸ }}")).toBeUndefined();
  });

  it("offers nothing, and breaks nothing, on a page that is not what Spook knows", async () => {
    for (const config of [undefined, null, "text", []]) {
      const editor = page(config, { inPanel: template() });
      expect(await labels(editor, "{{ trigger.‸ }}")).toBeUndefined();
      document.body.replaceChildren();
    }

    // In the editor, but not in its side panel.
    const draftEditor = Object.assign(
      document.createElement("manual-automation-editor"),
      { config: automation([template()]) },
    );
    const editor = Object.assign(document.createElement("ha-code-editor"), {
      mode: "jinja2",
    });
    draftEditor.append(editor);
    expect(await labels(editor, "{{ trigger.‸ }}")).toBeUndefined();
  });

  it("changes nothing of the draft", async () => {
    const freeze = (value: unknown): unknown => {
      if (typeof value === "object" && value !== null) {
        Object.values(value).forEach(freeze);
        Object.freeze(value);
      }
      return value;
    };
    const config = automation([
      { repeat: { count: 2, sequence: [template()] } },
    ]);
    const before = structuredClone(config);
    freeze(config);

    const path = ["actions", 0, "repeat", "sequence", 0];
    expect(await labels(page(config, { path }), "{{ repeat.‸ }}")).toContain(
      "last",
    );
    expect(config).toEqual(before);
  });
});

describe("a template in the visual script editor", () => {
  it("offers the fields, the variables and `this`, and no `trigger`", async () => {
    const config = {
      fields: { color: { name: "Color" } },
      variables: { everywhere: 1 },
      sequence: [{ variables: { before: 1 } }, template()],
    };
    const editor = page(config, { kind: "script", path: ["sequence", 1] });

    expect(await labels(editor, "{{ x‸")).toEqual([
      "this",
      "color",
      "everywhere",
      "before",
    ]);
    expect(await labels(editor, "{{ trigger.‸ }}")).toBeUndefined();
  });
});

describe("the YAML of one step", () => {
  const yaml: Setup = { elements: ACTION_YAML, mode: "yaml" };

  it("is read where it is in the draft", async () => {
    const config = automation([
      { variables: { before: 1 } },
      { variables: { old: 1 } },
    ]);
    // What the panel holds is how the step was when it opened.
    const editor = page(config, {
      ...yaml,
      path: ["actions", 1],
      inPanel: { variables: { older: 1 } },
    });

    const result = await offered(
      editor,
      'variables:\n  above: 1\n  mine: "{{ trigger.to‸pic }}"\n  below: 1',
    );
    expect(result?.typed).toBe("topic");
    expect(result?.labels).toContain("topic");

    const names = await labels(
      editor,
      'variables:\n  above: 1\n  mine: "{{ x‸ }}"\n  below: 1',
    );
    expect(names).toEqual(expect.arrayContaining(["before", "above"]));
    expect(names).not.toContain("below");
    expect(names).not.toContain("old");
  });

  it("is no script of its own when it is a sequence", async () => {
    history.replaceState(null, "", "/config/script/edit/1");
    const config = {
      sequence: [{ variables: { before: 1 } }, { sequence: [] }],
    };
    const editor = page(config, {
      ...yaml,
      kind: "script",
      path: ["sequence", 1],
    });
    expect(await labels(editor, 'sequence:\n  - event: "{{ x‸ }}"')).toContain(
      "before",
    );
  });

  it("is only a field when it is the data of an action", async () => {
    const config = automation([{ event: "a", event_data: {} }]);
    const editor = page(config, {
      mode: "yaml",
      elements: [
        "ha-automation-sidebar-action",
        "ha-automation-action-editor",
        "ha-automation-action-event",
        "ha-yaml-editor",
      ],
    });
    // These variables are data of the event: they define nothing.
    expect(
      await labels(editor, 'variables:\n  mine: 1\n  text: "{{ x‸ }}"'),
    ).not.toContain("mine");
    expect(await labels(editor, 'text: "{{ trigger.‸ }}"')).toContain("topic");
  });
});

describe("writeDraft", () => {
  it("writes no text that could look like YAML or a template", () => {
    const step = { action: "notify.notify", data: { "a: {{": "x: {{ y\n- z" } };
    const draft = visualDraft(page(automation([step, template()])));
    const written = writeDraft(draft?.config);

    expect(written?.text).not.toContain("{{");
    expect(written?.text).toContain("action: notify.notify");
  });

  it("gives nothing without a place in the draft", () => {
    expect(writeDraft({ actions: [] })).toBeUndefined();
    expect(writeDraft(undefined)).toBeUndefined();
  });
});
