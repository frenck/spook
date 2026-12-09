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
} from "../src/elements/badges/helpers";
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
    if (config.refuse) {
      throw new Error("Not a key this editor knows");
    }
    this.config = config;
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

/** Selects the edit or remove button of a row. */
const press = async (
  editor: EditorElement,
  index: number,
  button: "edit" | "remove",
) => {
  const buttons = rows(editor)[index].querySelectorAll("ha-icon-button");
  (buttons[button === "edit" ? 0 : 1] as HTMLElement).click();
  await settle(editor);
};

beforeAll(() => {
  customElements.define("test-entity-badge-editor", FakeEntityBadgeEditor);
  customElements.define("hui-entity-badge", FakeEntityBadge);
  customElements.define("test-form-badge", FakeFormBadge);
  customElements.define("test-plain-badge", FakePlainBadge);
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

    fire(yaml, "value-changed", { value: "not a badge", isValid: true });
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
    (
      root(editor).querySelector(".header ha-icon-button") as HTMLElement
    ).click();
    await settle(editor);

    expect(rows(editor)).toHaveLength(1);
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
