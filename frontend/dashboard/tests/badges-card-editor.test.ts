import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import { fakeHass } from "../../shared/tests/fake-hass";
import definition from "../src/elements/badges-card";
import {
  forgetHelpers,
  type BadgeConfig,
  type CardHelpers,
} from "../src/elements/badges/helpers";
import { TYPE_SETTLE_IN_MS } from "../src/elements/badges/editor";
import { register } from "../src/registration";
import { settle } from "./repairs-hass";

type EditorElement = HTMLElement & {
  hass?: HomeAssistant;
  setConfig(config: Record<string, unknown>): void;
  updateComplete: Promise<boolean>;
};

type CardClass = { getConfigElement(): Promise<EditorElement> };

/**
 * The editor of the entity badge, the way Home Assistant's own works: it
 * takes the badge with `setConfig`, and says what changed with
 * `config-changed`.
 */
class FakeEntityBadgeEditor extends HTMLElement {
  public hass?: HomeAssistant;

  public config?: BadgeConfig;

  public setConfig(config: BadgeConfig): void {
    // Home Assistant's own check: a badge has a type.
    if (config.refuse || !config.type) {
      throw new Error("Not a key this editor knows");
    }
    this.config = config;

    // Some editors say something while they are handed a badge.
    if (config.echo) {
      this.dispatchEvent(
        new CustomEvent("config-changed", {
          detail: { config: { ...config, echoed: true } },
          bubbles: true,
          composed: true,
        }),
      );
    }
  }

  /** What the person does in the editor: drops visibility, like some do. */
  public edit(changes: Record<string, unknown>): void {
    const rest = { ...this.config };
    delete rest.visibility;
    this.dispatchEvent(
      new CustomEvent("config-changed", {
        detail: { config: { ...rest, ...changes } },
        bubbles: true,
        composed: true,
      }),
    );
  }
}

class FakeEntityBadge extends HTMLElement {
  public static async getConfigElement() {
    return document.createElement("test-entity-badge-editor");
  }
}

/** A badge of somebody else, with a form and a first config. */
class FakeFormBadge extends HTMLElement {
  public static getStubConfig(
    _hass: HomeAssistant,
    _entities: string[],
    fallback: string[],
  ) {
    return { type: "ignored", entity: fallback[0] };
  }

  public static getConfigForm() {
    return { schema: [{ name: "entity", selector: { entity: {} } }] };
  }
}

/** A badge with no editor at all. */
class FakePlainBadge extends HTMLElement {}

/** A badge whose first config the badge picker has to wait for. */
class FakeWaitingBadge extends HTMLElement {
  public static async getStubConfig() {
    return { entity: "light.ceiling" };
  }
}

/**
 * A badge whose first config takes as long as the test says: each one asked
 * for waits until `heldStubs` hands it out.
 */
const heldStubs: (() => void)[] = [];

class FakeHeldBadge extends HTMLElement {
  public static getStubConfig() {
    return new Promise<Record<string, unknown>>((resolve) => {
      heldStubs.push(() => resolve({ entity: "light.ceiling" }));
    });
  }
}

/** A badge whose first config fails. */
class FakeFailingBadge extends HTMLElement {
  public static async getStubConfig() {
    throw new Error("No sensor to show");
  }
}

/**
 * A badge whose editor takes as long as the test says: each one asked for
 * waits until `slowEditors` hands it out.
 */
const slowEditors: ((name: string) => void)[] = [];

class FakeSlowBadge extends HTMLElement {
  public static getConfigElement() {
    return new Promise<HTMLElement>((resolve) => {
      slowEditors.push((name) => {
        const element = document.createElement("test-slow-badge-editor");
        element.dataset.name = name;
        resolve(element);
      });
    });
  }
}

class FakeSlowBadgeEditor extends HTMLElement {
  public setConfig(): void {}
}

/**
 * Home Assistant's icon button, as far as focus and `disabled` go. It hands
 * its focus to the button inside it, which is only there once it drew.
 */
class FakeIconButton extends HTMLElement {
  public disabled = false;

  public updateComplete?: Promise<void>;

  private _drawn = false;

  public connectedCallback(): void {
    this.tabIndex = 0;
    this.updateComplete = new Promise((resolve) =>
      setTimeout(() => {
        this._drawn = true;
        resolve();
      }),
    );
  }

  public focus(options?: FocusOptions): void {
    if (this._drawn) {
      super.focus(options);
    }
  }
}

const HASS = () =>
  fakeHass({
    states: {
      "light.ceiling": {
        entity_id: "light.ceiling",
        state: "on",
        attributes: { friendly_name: "Ceiling" },
        last_changed: "",
        last_updated: "",
        context: { id: "" },
      },
    },
  } as Partial<HomeAssistant>);

const cardClass = () =>
  customElements.get(definition.tag) as unknown as CardClass;

let changes: Record<string, unknown>[];

/** Opens the editor on a config, the way the card dialog does. */
const open = async (
  config: Record<string, unknown>,
): Promise<EditorElement> => {
  const editor = await cardClass().getConfigElement();
  editor.hass = HASS();
  editor.setConfig({ type: `custom:${definition.tag}`, ...config });
  editor.addEventListener("config-changed", (event) => {
    const { config: changed } = (event as CustomEvent).detail;
    changes.push(changed);
    // The card dialog hands the config straight back.
    editor.setConfig(changed);
  });
  document.body.append(editor);
  await settle(editor);
  return editor;
};

/** Waits for a type typed in YAML to settle, and its editor to load. */
const typeSettles = async (editor: EditorElement) => {
  await new Promise((resolve) => setTimeout(resolve, TYPE_SETTLE_IN_MS + 10));
  await settle(editor);
};

const lastConfig = () => changes[changes.length - 1];

const root = (editor: EditorElement) => editor.shadowRoot!;

const rows = (editor: EditorElement) => [
  ...root(editor).querySelectorAll<HTMLElement>(".badge"),
];

/** The text of each row: what it is, and what it says under that. */
const rowTexts = (editor: EditorElement) =>
  rows(editor).map((row) =>
    [...row.querySelectorAll(".content span")].map((span) => span.textContent),
  );

const fire = (target: Element, type: string, detail: unknown) =>
  target.dispatchEvent(
    new CustomEvent(type, { detail, bubbles: true, composed: true }),
  );

type RowButton = HTMLElement & { disabled: boolean };

const button = (
  editor: EditorElement,
  index: number,
  name: "up" | "down" | "edit" | "remove",
) => rows(editor)[index].querySelector<RowButton>(`.${name}`)!;

/** Selects a button of a row. */
const press = async (
  editor: EditorElement,
  index: number,
  name: "up" | "down" | "edit" | "remove",
) => {
  button(editor, index, name).click();
  await settle(editor);
};

/** Selects a button in the header of one badge's editor. */
const pressHeader = async (editor: EditorElement, name: "back" | "code") => {
  const buttons = root(editor).querySelectorAll<HTMLElement>(
    ".header ha-icon-button",
  );
  buttons[name === "back" ? 0 : 1].click();
  await settle(editor);
};

beforeAll(() => {
  customElements.define("test-entity-badge-editor", FakeEntityBadgeEditor);
  customElements.define("hui-entity-badge", FakeEntityBadge);
  customElements.define("test-form-badge", FakeFormBadge);
  customElements.define("test-plain-badge", FakePlainBadge);
  customElements.define("test-waiting-badge", FakeWaitingBadge);
  customElements.define("test-failing-badge", FakeFailingBadge);
  customElements.define("test-held-badge", FakeHeldBadge);
  customElements.define("test-slow-badge", FakeSlowBadge);
  customElements.define("test-slow-badge-editor", FakeSlowBadgeEditor);
  customElements.define("ha-icon-button", FakeIconButton);
  // Something has to be listed for the sortable list to have its handles.
  customElements.define("ha-sortable", class extends HTMLElement {});
  register(definition);
  window.customBadges = [
    ...(window.customBadges ?? []),
    { type: "test-form-badge", name: "Form badge" },
  ];
});

beforeEach(() => {
  changes = [];
  slowEditors.length = 0;
  heldStubs.length = 0;
  forgetHelpers();
});

afterEach(() => {
  document.body.replaceChildren();
});

describe("the list", () => {
  it("shows each badge by what it is about", async () => {
    const editor = await open({
      badges: [
        "light.ceiling",
        { type: "entity", entity: "light.gone" },
        { type: "entity" },
        { type: "custom:test-form-badge", entity: "light.ceiling" },
        { type: "custom:somebody-else-badge" },
      ],
    });

    expect(rowTexts(editor)).toEqual([
      ["Ceiling", "light.ceiling"],
      [
        "light.gone",
        "<component.spook.config_panel.badges_card.editor.entity_not_found>",
      ],
      [
        "<component.spook.config_panel.badges_card.editor.entity>",
        "<component.spook.config_panel.badges_card.editor.no_entity>",
      ],
      ["Form badge", "Ceiling"],
      ["custom:somebody-else-badge"],
    ]);
    expect(
      rows(editor).map((row) => row.classList.contains("missing")),
    ).toEqual([false, true, true, false, false]);
  });

  it("has drag handles only where the frontend can sort", async () => {
    const editor = await open({ badges: ["light.ceiling"] });

    expect(root(editor).querySelector(".handle")).not.toBeNull();
  });

  it("says so when there are no badges", async () => {
    const editor = await open({ badges: [] });

    expect(root(editor).querySelector(".hint")?.textContent).toBe(
      "<component.spook.config_panel.badges_card.editor.badges.empty>",
    );
  });

  it("changes the alignment, and leaves it out once cleared", async () => {
    const editor = await open({ badges: [], alignment: "end" });
    const form = root(editor).querySelector("ha-form")!;

    fire(form, "value-changed", { value: { alignment: "center" } });
    expect(lastConfig()).toMatchObject({ alignment: "center" });

    fire(form, "value-changed", { value: { alignment: undefined } });
    expect(lastConfig()).not.toHaveProperty("alignment");
  });
});

describe("a config it cannot edit", () => {
  it.each([
    ["badges that are no list", { badges: "light.kitchen" }],
    ["no badges at all", {}],
    ["a badge that is no badge", { badges: [["light.kitchen"]] }],
    ["an alignment it does not know", { badges: [], alignment: "left" }],
  ])(
    "refuses %s, so Home Assistant shows its code editor",
    async (_, config) => {
      const editor = await cardClass().getConfigElement();

      expect(() =>
        editor.setConfig({ type: `custom:${definition.tag}`, ...config }),
      ).toThrow();
    },
  );
});

describe("adding", () => {
  it("adds an entity badge straight from the entity picked", async () => {
    const editor = await open({ badges: ["light.ceiling"] });

    fire(root(editor).querySelector("ha-form.add")!, "value-changed", {
      value: { add_entity: "sensor.temperature" },
    });

    expect(lastConfig().badges).toEqual([
      "light.ceiling",
      { type: "entity", entity: "sensor.temperature", show_name: true },
    ]);
  });

  it("adds another badge the way it starts, and opens it", async () => {
    const editor = await open({ badges: [] });

    fire(root(editor).querySelector("ha-form.add")!, "value-changed", {
      value: { add_other: "custom:test-form-badge" },
    });
    await settle(editor);

    expect(lastConfig().badges).toEqual([
      { type: "custom:test-form-badge", entity: "light.ceiling" },
    ]);
    expect(root(editor).querySelector(".header")).not.toBeNull();
  });

  it("waits for a first config the badge has to look up", async () => {
    const editor = await open({ badges: [] });

    fire(root(editor).querySelector("ha-form.add")!, "value-changed", {
      value: { add_other: "custom:test-waiting-badge" },
    });
    await settle(editor);

    expect(lastConfig().badges).toEqual([
      { type: "custom:test-waiting-badge", entity: "light.ceiling" },
    ]);
  });

  it("adds the bare badge when its first config fails", async () => {
    const failed = vi.spyOn(console, "error").mockImplementation(() => {});
    const editor = await open({ badges: [] });

    fire(root(editor).querySelector("ha-form.add")!, "value-changed", {
      value: { add_other: "custom:test-failing-badge" },
    });
    await settle(editor);

    expect(lastConfig().badges).toEqual([
      { type: "custom:test-failing-badge" },
    ]);
    expect(failed).toHaveBeenCalled();
    failed.mockRestore();
  });

  it("adds without opening it when another badge was opened meanwhile", async () => {
    const editor = await open({ badges: ["light.ceiling"] });

    fire(root(editor).querySelector("ha-form.add")!, "value-changed", {
      value: { add_other: "custom:test-held-badge" },
    });
    await settle(editor);
    await press(editor, 0, "edit");

    heldStubs.shift()!();
    await settle(editor);

    expect(lastConfig().badges).toEqual([
      "light.ceiling",
      { type: "custom:test-held-badge", entity: "light.ceiling" },
    ]);
    expect(root(editor).querySelector(".title")?.textContent).toBe("Ceiling");
  });

  it("adds without opening it when the badges changed meanwhile", async () => {
    const editor = await open({ badges: ["light.ceiling"] });

    fire(root(editor).querySelector("ha-form.add")!, "value-changed", {
      value: { add_other: "custom:test-held-badge" },
    });
    await settle(editor);
    await press(editor, 0, "remove");

    heldStubs.shift()!();
    await settle(editor);

    expect(lastConfig().badges).toEqual([
      { type: "custom:test-held-badge", entity: "light.ceiling" },
    ]);
    expect(root(editor).querySelector(".header")).toBeNull();
  });

  it("adds nothing once the editor is gone, the card in YAML meanwhile", async () => {
    const editor = await open({ badges: ["light.ceiling"] });

    fire(root(editor).querySelector("ha-form.add")!, "value-changed", {
      value: { add_other: "custom:test-held-badge" },
    });
    await settle(editor);
    editor.remove();

    heldStubs.shift()!();
    await settle(editor);

    expect(changes).toEqual([]);
  });

  it("offers every badge listed for the badge picker", async () => {
    const editor = await open({ badges: [] });
    const form = root(editor).querySelector("ha-form.add") as HTMLElement & {
      schema: {
        name: string;
        selector: { select: { options: unknown[] } };
      }[];
    };
    const options = form.schema[1].selector.select.options;

    expect(options).toContainEqual({
      value: "custom:test-form-badge",
      label: "Form badge",
    });
  });
});

describe("changing the list", () => {
  it("removes a badge", async () => {
    const editor = await open({ badges: ["light.ceiling", "sun.sun"] });

    await press(editor, 0, "remove");

    expect(lastConfig().badges).toEqual(["sun.sun"]);
  });

  it("moves a badge where it was dropped", async () => {
    const editor = await open({ badges: ["light.a", "light.b", "light.c"] });

    fire(root(editor).querySelector("ha-sortable")!, "item-moved", {
      oldIndex: 2,
      newIndex: 0,
    });

    expect(lastConfig().badges).toEqual(["light.c", "light.a", "light.b"]);
  });

  it("moves a badge with the buttons, for whoever does not drag", async () => {
    const editor = await open({ badges: ["light.a", "light.b", "light.c"] });

    expect(button(editor, 0, "up").disabled).toBe(true);
    expect(button(editor, 0, "down").disabled).toBe(false);
    expect(button(editor, 2, "down").disabled).toBe(true);

    await press(editor, 0, "down");
    expect(lastConfig().badges).toEqual(["light.b", "light.a", "light.c"]);

    await press(editor, 2, "up");
    expect(lastConfig().badges).toEqual(["light.b", "light.c", "light.a"]);
  });

  it("keeps the focus on the badge that moved", async () => {
    const editor = await open({ badges: ["light.a", "light.b", "light.c"] });

    await press(editor, 0, "down");
    expect(root(editor).activeElement).toBe(button(editor, 1, "down"));

    // At the bottom it can go no further down: the focus goes to up.
    await press(editor, 1, "down");
    expect(root(editor).activeElement).toBe(button(editor, 2, "up"));
  });
});

describe("one badge", () => {
  it("edits it with its own editor, and keeps that badge's events inside", async () => {
    const editor = await open({
      badges: [
        "light.ceiling",
        {
          type: "entity",
          entity: "sun.sun",
          visibility: [{ condition: "user" }],
        },
      ],
    });
    const escaped = vi.fn();
    document.body.addEventListener("config-changed", escaped);

    await press(editor, 1, "edit");
    const badgeEditor = root(editor).querySelector(
      "test-entity-badge-editor",
    ) as FakeEntityBadgeEditor;
    expect(badgeEditor.config).toEqual({
      type: "entity",
      entity: "sun.sun",
      visibility: [{ condition: "user" }],
    });

    badgeEditor.edit({ show_state: false });
    document.body.removeEventListener("config-changed", escaped);

    expect(lastConfig().badges).toEqual([
      "light.ceiling",
      {
        type: "entity",
        entity: "sun.sun",
        show_state: false,
        visibility: [{ condition: "user" }],
      },
    ]);
    // Only the card's own config reaches the dialog, not the badge's.
    expect(
      escaped.mock.calls.map(([event]) => event.detail.config.type),
    ).toEqual(["custom:spook-badges-card"]);
  });

  it("writes out an entity ID on its own, once it is edited", async () => {
    const editor = await open({ badges: ["light.ceiling"] });

    await press(editor, 0, "edit");
    const badgeEditor = root(editor).querySelector(
      "test-entity-badge-editor",
    ) as FakeEntityBadgeEditor;
    expect(badgeEditor.config).toEqual({
      type: "entity",
      entity: "light.ceiling",
      show_name: true,
    });
    expect(changes).toEqual([]);

    badgeEditor.edit({ show_icon: false });
    expect(lastConfig().badges).toEqual([
      {
        type: "entity",
        entity: "light.ceiling",
        show_name: true,
        show_icon: false,
      },
    ]);
  });

  it("hands the saved badge back to its editor after each change", async () => {
    const editor = await open({
      badges: [{ type: "entity", entity: "sun.sun", echo: true }],
    });

    await press(editor, 0, "edit");
    const badgeEditor = root(editor).querySelector(
      "test-entity-badge-editor",
    ) as FakeEntityBadgeEditor;

    // What it said while it was handed the badge is no change.
    expect(changes).toEqual([]);

    badgeEditor.edit({ entity: "sensor.next_alarm" });

    expect(changes).toHaveLength(1);
    expect(badgeEditor.config).toEqual(
      (lastConfig().badges as BadgeConfig[])[0],
    );
    expect(badgeEditor.config).toMatchObject({ entity: "sensor.next_alarm" });
  });

  it("makes a badge without a type an entity badge, its name left as is", async () => {
    const editor = await open({ badges: [{ entity: "light.ceiling" }] });

    await press(editor, 0, "edit");
    const badgeEditor = root(editor).querySelector(
      "test-entity-badge-editor",
    ) as FakeEntityBadgeEditor;

    expect(badgeEditor.config).toEqual({
      type: "entity",
      entity: "light.ceiling",
    });
    expect(root(editor).querySelector("ha-yaml-editor")).toBeNull();
  });

  it("edits a badge with a form through Home Assistant's form", async () => {
    const editor = await open({
      badges: [{ type: "custom:test-form-badge", entity: "light.a" }],
    });

    await press(editor, 0, "edit");
    const form = root(editor).querySelector("ha-form") as HTMLElement & {
      data: unknown;
    };
    expect(form.data).toEqual({
      type: "custom:test-form-badge",
      entity: "light.a",
    });

    fire(form, "value-changed", {
      value: { type: "custom:test-form-badge", entity: "light.b" },
    });
    expect(lastConfig().badges).toEqual([
      { type: "custom:test-form-badge", entity: "light.b" },
    ]);
  });

  it("edits a badge without any editor in YAML", async () => {
    const editor = await open({
      badges: [{ type: "custom:test-plain-badge" }],
    });

    await press(editor, 0, "edit");
    const yaml = root(editor).querySelector("ha-yaml-editor")!;
    expect(yaml).not.toBeNull();

    fire(yaml, "value-changed", { value: 42, isValid: true });
    fire(yaml, "value-changed", { value: {}, isValid: false });
    expect(changes).toEqual([]);

    fire(yaml, "value-changed", {
      value: { type: "custom:test-plain-badge", text: "Hi" },
      isValid: true,
    });
    expect(lastConfig().badges).toEqual([
      { type: "custom:test-plain-badge", text: "Hi" },
    ]);
  });

  it("takes an entity ID on its own in YAML, the way the card does", async () => {
    const editor = await open({
      badges: [{ type: "custom:test-plain-badge" }],
    });

    await press(editor, 0, "edit");
    fire(root(editor).querySelector("ha-yaml-editor")!, "value-changed", {
      value: "light.kitchen",
      isValid: true,
    });

    expect(lastConfig().badges).toEqual([
      { type: "entity", entity: "light.kitchen", show_name: true },
    ]);
  });

  it("says so under the YAML when it is no badge, until it is one", async () => {
    const editor = await open({
      badges: [{ type: "custom:test-plain-badge" }],
    });

    await press(editor, 0, "edit");
    const yaml = root(editor).querySelector("ha-yaml-editor")!;
    for (const value of [42, ["light.kitchen"], null, "  "]) {
      fire(yaml, "value-changed", { value, isValid: true });
      await settle(editor);
      expect(root(editor).textContent).toContain(
        "badges_card.editor.not_a_badge",
      );
    }
    expect(changes).toEqual([]);

    fire(yaml, "value-changed", {
      value: { type: "custom:test-plain-badge" },
      isValid: true,
    });
    await settle(editor);
    expect(root(editor).textContent).not.toContain(
      "badges_card.editor.not_a_badge",
    );
  });

  it("ignores the visual editor left behind once in YAML", async () => {
    const editor = await open({
      badges: [{ type: "entity", entity: "light.a" }],
    });

    await press(editor, 0, "edit");
    const visual = root(editor).querySelector(
      "test-entity-badge-editor",
    ) as FakeEntityBadgeEditor;
    await pressHeader(editor, "code");
    fire(root(editor).querySelector("ha-yaml-editor")!, "value-changed", {
      value: { type: "entity", entity: "light.b" },
      isValid: true,
    });

    // Late, from the editor no longer shown.
    visual.edit({ entity: "light.c" });

    expect(lastConfig().badges).toEqual([
      { type: "entity", entity: "light.b" },
    ]);
  });

  it("shows only the YAML for a badge without an editor", async () => {
    const editor = await open({
      badges: [{ type: "custom:test-plain-badge" }],
    });

    await press(editor, 0, "edit");

    expect(root(editor).querySelector("ha-yaml-editor")).not.toBeNull();
    // No second place to edit its conditions: they are in the YAML.
    expect(root(editor).querySelector("h3")).toBeNull();
    expect(root(editor).textContent).not.toContain("visibility");
  });

  it("finds the editor of the type the YAML changes to, and stays in YAML", async () => {
    const editor = await open({
      badges: [{ type: "entity", entity: "light.a" }],
    });

    await press(editor, 0, "edit");
    await pressHeader(editor, "code");
    const yaml = root(editor).querySelector("ha-yaml-editor")!;
    const createBadgeElement = vi.fn(() => document.createElement("div"));
    window.loadCardHelpers = async () =>
      ({
        createBadgeElement,
      }) as unknown as CardHelpers;

    // Typed one key at a time: only the type it settles on is looked up.
    for (const type of ["c", "cu", "custom:test-form-badge"]) {
      fire(yaml, "value-changed", {
        value: { type, entity: "light.a" },
        isValid: true,
      });
    }
    await typeSettles(editor);
    delete window.loadCardHelpers;
    expect(createBadgeElement).not.toHaveBeenCalled();

    // The same YAML editor, with what was typed in it.
    expect(root(editor).querySelector("ha-yaml-editor")).toBe(yaml);

    await pressHeader(editor, "code");
    expect(root(editor).querySelector("test-entity-badge-editor")).toBeNull();
    expect(root(editor).querySelector("ha-form")).not.toBeNull();
  });

  it("drops an editor for a type the YAML no longer says", async () => {
    const editor = await open({
      badges: [{ type: "entity", entity: "light.a" }],
    });

    await press(editor, 0, "edit");
    await pressHeader(editor, "code");
    const yaml = root(editor).querySelector("ha-yaml-editor")!;
    const codeButton = () =>
      root(editor).querySelectorAll<HTMLElement & { disabled: boolean }>(
        ".header ha-icon-button",
      )[1];

    // Another type, whose editor takes its time: back to the visual
    // editor waits for it.
    fire(yaml, "value-changed", {
      value: { type: "custom:test-slow-badge", entity: "light.a" },
      isValid: true,
    });
    await typeSettles(editor);
    expect(slowEditors).toHaveLength(1);
    expect(codeButton().disabled).toBe(true);

    // Changed back before it came in: the editor there is right again.
    fire(yaml, "value-changed", {
      value: { type: "entity", entity: "light.a" },
      isValid: true,
    });
    await settle(editor);
    expect(codeButton().disabled).toBe(false);

    slowEditors.shift()!("late");
    await settle(editor);
    await pressHeader(editor, "code");

    expect(root(editor).querySelector("test-slow-badge-editor")).toBeNull();
    expect(
      root(editor).querySelector("test-entity-badge-editor"),
    ).not.toBeNull();
  });

  it("stays in YAML when the new type has no editor", async () => {
    const editor = await open({
      badges: [{ type: "entity", entity: "light.a" }],
    });

    await press(editor, 0, "edit");
    await pressHeader(editor, "code");
    fire(root(editor).querySelector("ha-yaml-editor")!, "value-changed", {
      value: { type: "custom:test-plain-badge" },
      isValid: true,
    });
    await typeSettles(editor);
    await pressHeader(editor, "code");

    expect(root(editor).querySelector("ha-yaml-editor")).not.toBeNull();
    expect(root(editor).querySelector("test-entity-badge-editor")).toBeNull();
  });

  it("drops an editor that comes in for a badge no longer open", async () => {
    const editor = await open({
      badges: [
        { type: "custom:test-slow-badge", name: "first" },
        { type: "custom:test-slow-badge", name: "second" },
      ],
    });

    // Open the first, go back while it loads, remove it, open the next,
    // which is now in the same place.
    await press(editor, 0, "edit");
    await pressHeader(editor, "back");
    await press(editor, 0, "remove");
    await press(editor, 0, "edit");

    slowEditors[0]("first");
    await settle(editor);
    expect(root(editor).querySelector("test-slow-badge-editor")).toBeNull();

    slowEditors[1]("second");
    await settle(editor);
    expect(
      root(editor).querySelector<HTMLElement>("test-slow-badge-editor")?.dataset
        .name,
    ).toBe("second");
  });

  it("goes to YAML when its own editor refuses the badge", async () => {
    const editor = await open({
      badges: [{ type: "entity", entity: "sun.sun", refuse: true }],
    });

    await press(editor, 0, "edit");

    expect(root(editor).querySelector("ha-yaml-editor")).not.toBeNull();
    expect(root(editor).textContent).toContain("badges_card.editor.refused");
  });

  it("goes back to the list with the back arrow", async () => {
    const editor = await open({ badges: ["light.ceiling"] });

    await press(editor, 0, "edit");
    await pressHeader(editor, "back");

    expect(rows(editor)).toHaveLength(1);
  });

  it("goes back to the list when the open badge changed in the card's code editor", async () => {
    const editor = await open({ badges: ["light.a", "light.b"] });

    await press(editor, 1, "edit");
    editor.setConfig({
      type: `custom:${definition.tag}`,
      badges: ["light.a", { type: "entity", entity: "light.c" }],
    });
    await settle(editor);

    expect(root(editor).querySelector(".header")).toBeNull();
    expect(rows(editor)).toHaveLength(2);
  });

  it("stays open when only another badge changed, or this one through its editor", async () => {
    const editor = await open({
      badges: ["light.a", { type: "entity", entity: "light.b" }],
    });

    await press(editor, 1, "edit");
    editor.setConfig({
      type: `custom:${definition.tag}`,
      badges: ["light.z", { entity: "light.b", type: "entity" }],
    });
    await settle(editor);
    (
      root(editor).querySelector(
        "test-entity-badge-editor",
      ) as FakeEntityBadgeEditor
    ).edit({ show_state: false });
    await settle(editor);

    expect(root(editor).querySelector(".header")).not.toBeNull();
    expect(
      root(editor).querySelector("test-entity-badge-editor"),
    ).not.toBeNull();
  });

  it("moves the focus to the back arrow, and back to the badge's edit button", async () => {
    const editor = await open({ badges: ["light.a", "light.b"] });

    await press(editor, 1, "edit");
    const back = root(editor).querySelector(".header ha-icon-button");
    expect(root(editor).activeElement).toBe(back);

    await pressHeader(editor, "back");
    expect(root(editor).activeElement).toBe(button(editor, 1, "edit"));
  });

  it("waits for the badge's editor before it offers the code editor", async () => {
    const editor = await open({
      badges: [{ type: "custom:test-slow-badge", entity: "light.a" }],
    });

    await press(editor, 0, "edit");
    const codeButton = root(editor).querySelectorAll<
      HTMLElement & { disabled: boolean }
    >(".header ha-icon-button")[1];
    expect(codeButton.disabled).toBe(true);

    slowEditors.shift()!("first");
    await settle(editor);
    expect(codeButton.disabled).toBe(false);
  });

  it("goes back to the list when the badge is gone from the config", async () => {
    const editor = await open({ badges: ["light.a", "light.b"] });

    await press(editor, 1, "edit");
    editor.setConfig({ type: `custom:${definition.tag}`, badges: ["light.a"] });
    await settle(editor);

    expect(rows(editor)).toHaveLength(1);
  });
});

describe("visibility of one badge", () => {
  afterEach(() => {
    delete window.loadCardHelpers;
  });

  it("says the badge shows anyway when Home Assistant cannot read them", async () => {
    window.loadCardHelpers = async () =>
      ({
        createBadgeElement: () => document.createElement("div"),
      }) as unknown as CardHelpers;
    const editor = await open({
      badges: [
        {
          type: "entity",
          entity: "light.ceiling",
          visibility: [{ condition: "user", users: ["a"] }],
        },
      ],
    });

    await press(editor, 0, "edit");

    expect(root(editor).textContent).toContain(
      "badges_card.editor.visibility.not_read",
    );
    // The section stays, so the conditions can be edited for after the update.
    expect(root(editor).textContent).toContain(
      "badges_card.editor.visibility.description",
    );
  });

  it("says nothing of it when Home Assistant reads them", async () => {
    window.loadCardHelpers = async () =>
      ({
        createBadgeElement: () => document.createElement("div"),
        subscribeVisibility: () => ({ unsubscribe: () => undefined }),
      }) as unknown as CardHelpers;
    const editor = await open({ badges: ["light.ceiling"] });

    await press(editor, 0, "edit");

    expect(root(editor).textContent).toContain(
      "badges_card.editor.visibility.description",
    );
    expect(root(editor).textContent).not.toContain(
      "badges_card.editor.visibility.not_read",
    );
  });

  it("says it cannot edit them without the card dialog's editor", async () => {
    const editor = await open({ badges: ["light.ceiling"] });

    await press(editor, 0, "edit");

    expect(root(editor).textContent).toContain(
      "badges_card.editor.visibility.unavailable",
    );
  });

  it("edits them with the card dialog's editor, one condition on its own too", async () => {
    customElements.define(
      "hui-card-visibility-editor",
      class extends HTMLElement {},
    );
    const editor = await open({
      badges: [
        {
          type: "entity",
          entity: "light.ceiling",
          visibility: { condition: "user", users: ["a"] },
        },
      ],
    });

    await press(editor, 0, "edit");
    const visibility = root(editor).querySelector(
      "hui-card-visibility-editor",
    ) as HTMLElement & { config: BadgeConfig; entityId: string };
    expect(visibility.config.visibility).toEqual([
      { condition: "user", users: ["a"] },
    ]);
    expect(visibility.entityId).toBe("light.ceiling");

    // What the visibility editor hands back: the badge, conditions and all.
    fire(visibility, "value-changed", {
      value: { type: "entity", entity: "light.ceiling" },
    });
    expect(lastConfig().badges).toEqual([
      { type: "entity", entity: "light.ceiling" },
    ]);
    const badgeEditor = root(editor).querySelector(
      "test-entity-badge-editor",
    ) as FakeEntityBadgeEditor;
    expect(badgeEditor.config).toEqual({
      type: "entity",
      entity: "light.ceiling",
    });
  });
});
