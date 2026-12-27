import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const LINE = '[data-spook="open-in-vscode"]';
const TICKET = "ab".repeat(24);
const trusted = { isTrusted: true } as PointerEvent;

type Documents = Record<string, { kind: string; key: string }>;

/** A made up Home Assistant, as far as the menus look at it. */
function home(documents: Documents = {}) {
  let userData: (message: { value: unknown }) => void = () => {};
  const callWS = vi.fn(async ({ type }: { type: string }): Promise<unknown> => {
    if (type === "spook/editor/saved_documents") return { documents };
    if (type === "spook/editor/handoff") return { ticket: TICKET };
    throw new Error(`Not expected: ${type}`);
  });
  const hass = {
    user: { is_admin: true },
    entities: Object.fromEntries(Object.keys(documents).map((id) => [id, {}])),
    callWS,
    loadBackendTranslation: vi.fn(
      async () => (key: string) => key.split(".").pop(),
    ),
    connection: {
      subscribeMessage: vi.fn(async (callback: typeof userData) => {
        userData = callback;
        callback({ value: null });
        return () => {};
      }),
    },
  };
  const element = Object.assign(document.createElement("home-assistant"), {
    hass,
  });
  document.body.append(element);

  return {
    element,
    hass,
    callWS,
    flip: (on: boolean) => userData({ value: { code_editor: on } }),
    asked: (type: string) =>
      callWS.mock.calls
        .map(([message]) => message)
        .filter((m) => m.type === type),
  };
}

const at = (pathname: string) => {
  vi.stubGlobal("location", { pathname, assign: vi.fn() });
};

const item = (value: string) =>
  Object.assign(document.createElement("ha-dropdown-item"), {
    value,
    textContent: value,
  });

const divider = () => document.createElement("wa-divider");

/** A menu of Home Assistant, in the shadow root of its page. */
function menuIn(page: HTMLElement, ...lines: Element[]) {
  const menu = document.createElement("ha-dropdown");
  menu.append(...lines);
  (page.shadowRoot ?? page.attachShadow({ mode: "open" })).append(menu);
  return menu;
}

/** The page of an automation, a script or a scene. */
function editor(kind: string, key: string | null) {
  const page = Object.assign(document.createElement(`ha-${kind}-editor`), {
    [`${kind}Id`]: key,
  });
  document.body.append(page);
  const edit = item(kind === "scene" ? "toggle-yaml" : "toggle_yaml_mode");
  const menu = menuIn(page, item("rename"), edit, divider(), item("delete"));
  return { page, menu, edit };
}

function dashboard(lovelace: object) {
  const page = Object.assign(document.createElement("hui-root"), { lovelace });
  document.body.append(page);
  const edit = item("ui.panel.lovelace.editor.menu.raw_editor");
  return { page, menu: menuIn(page, edit, item("other")), edit };
}

const show = (menu: Element) => {
  menu.dispatchEvent(
    new CustomEvent("wa-show", { bubbles: true, composed: true }),
  );
  return [...menu.querySelectorAll(LINE)];
};

/** Select a line, the way the menu says so. True when the page heard it. */
const select = (menu: Element, line: Element) => {
  const heard = vi.fn();
  menu.addEventListener("wa-select", heard);
  menu.dispatchEvent(
    new CustomEvent("wa-select", {
      bubbles: true,
      composed: true,
      detail: { item: line },
    }),
  );
  menu.removeEventListener("wa-select", heard);
  return heard.mock.calls.length > 0;
};

const settle = async () => {
  for (let round = 0; round < 3; round++) {
    await new Promise((resolve) => setTimeout(resolve));
  }
};

const dialogs = () => [...document.querySelectorAll("dialog")];

let follow: (page: HTMLElement) => void;
const listeners: [string, EventListener][] = [];

beforeEach(async () => {
  // Every test is a new page load, with nothing known yet. The listeners of
  // the one before are still on this window.
  vi.resetModules();
  const listen = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject, options) => {
      listeners.push([type, listener as EventListener]);
      listen(type, listener, options);
    },
  );
  ({ follow } = await import("../src/open-in-vscode/menus"));
});

afterEach(() => {
  for (const [type, listener] of listeners.splice(0)) {
    window.removeEventListener(type, listener, true);
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const HALL = { "automation.hall": { kind: "automation", key: "hall" } };

describe("the page of an item", () => {
  it.each(["automation", "script", "scene"])(
    "has the line below Edit in YAML for a saved %s",
    async (kind) => {
      at(`/config/${kind}/edit/hall`);
      const ha = home({ [`${kind}.hallway`]: { kind, key: "hall" } });
      const { page, menu, edit } = editor(kind, "hall");
      follow(page);
      await settle();

      const [line, ...more] = show(menu);

      expect(more).toEqual([]);
      expect(edit.nextElementSibling).toBe(line);
      expect(line.localName).toBe("ha-dropdown-item");
      expect(line.textContent).toBe("label");
      expect(line.querySelector("ha-svg-icon")).toHaveProperty("slot", "icon");

      // Home Assistant's page never hears of it.
      expect(select(menu, line)).toBe(false);
      await settle();
      expect(ha.asked("spook/editor/handoff")).toEqual([
        { type: "spook/editor/handoff", kind, key: "hall" },
      ]);
      expect(dialogs()[0].textContent).toContain("tooltip");
    },
  );

  it("knows a key the address had to encode", async () => {
    at("/config/automation/edit/Living%20room");
    home({ "automation.x": { kind: "automation", key: "Living room" } });
    const { page, menu } = editor("automation", "Living%20room");
    follow(page);
    await settle();

    expect(show(menu)).toHaveLength(1);
  });

  it.each([null, "from_package"])(
    "has no line for something Spook cannot open (%s)",
    async (key) => {
      at("/config/automation/edit/new");
      home(HALL);
      const { page, menu } = editor("automation", key);
      follow(page);
      await settle();

      expect(show(menu)).toEqual([]);
    },
  );

  it("leaves the lines of Home Assistant to Home Assistant", async () => {
    at("/config/automation/edit/hall");
    home(HALL);
    const { page, menu, edit } = editor("automation", "hall");
    follow(page);
    await settle();
    show(menu);

    expect(select(menu, edit)).toBe(true);
    await settle();
    expect(dialogs()).toEqual([]);
  });

  it("never has two lines, however often it opens", async () => {
    at("/config/automation/edit/hall");
    const ha = home(HALL);
    const { page, menu } = editor("automation", "hall");
    follow(page);
    await settle();

    for (let time = 0; time < 3; time++) {
      expect(show(menu)).toHaveLength(1);
    }
    follow(page);
    await settle();
    expect(ha.asked("spook/editor/saved_documents")).toHaveLength(1);
  });

  it("is about the next automation after going there", async () => {
    at("/config/automation/edit/hall");
    const ha = home({
      ...HALL,
      "automation.porch": { kind: "automation", key: "porch" },
    });
    const { page, menu } = editor("automation", "hall");
    follow(page);
    await settle();
    show(menu);

    at("/config/automation/edit/porch");
    Object.assign(page, { automationId: "porch" });
    follow(page);
    const [line] = show(menu);
    select(menu, line);
    await settle();

    expect(ha.asked("spook/editor/handoff")).toEqual([
      { type: "spook/editor/handoff", kind: "automation", key: "porch" },
    ]);
  });

  it("does not add a line to a menu that is open already", async () => {
    at("/config/automation/edit/hall");
    home(HALL);
    const { page, menu } = editor("automation", "hall");
    follow(page);

    expect(show(menu)).toEqual([]);
    await settle();
    expect(menu.querySelector(LINE)).toBeNull();
    expect(show(menu)).toHaveLength(1);
  });

  it("asks again after a failure, when the next menu opens", async () => {
    at("/config/automation/edit/hall");
    const ha = home(HALL);
    ha.callWS.mockRejectedValueOnce({ code: "not_loaded" });
    const { page, menu } = editor("automation", "hall");
    follow(page);
    await settle();

    follow(page);
    expect(ha.asked("spook/editor/saved_documents")).toHaveLength(1);
    expect(show(menu)).toEqual([]);
    await settle();
    expect(show(menu)).toHaveLength(1);
  });

  it("asks nothing for a menu of a page it does not know", async () => {
    at("/config/automation/dashboard");
    const ha = home(HALL);
    const { page } = editor("automation", "hall");
    follow(page);
    await settle();

    page.remove();
    at("/energy");
    const menu = document.createElement("ha-dropdown");
    document.body.append(menu);
    show(menu);
    ha.flip(true);
    await settle();

    expect(ha.asked("spook/editor/saved_documents")).toHaveLength(1);
  });

  it("asks again after a change of the registry", async () => {
    at("/config/automation/edit/hall");
    const ha = home(HALL);
    const { page } = editor("automation", "hall");
    follow(page);
    await settle();

    ha.hass.entities = Object.fromEntries(
      Array.from({ length: 3 }, (_, at) => [`automation.n${at}`, {}]),
    );
    ha.hass.entities["light.hall"] = {};
    follow(page);
    await settle();

    const amounts = ha
      .asked("spook/editor/saved_documents")
      .map((message) => (message as unknown as { ids: string[] }).ids.length);
    expect(amounts).toEqual([1, 3]);
  });
});

describe("the switch of Spook in the code editor", () => {
  it("takes the line from an open menu, and puts it in the next one", async () => {
    at("/config/automation/edit/hall");
    const ha = home(HALL);
    const { page, menu } = editor("automation", "hall");
    follow(page);
    await settle();
    expect(show(menu)).toHaveLength(1);

    ha.flip(false);
    expect(menu.querySelector(LINE)).toBeNull();
    expect(show(menu)).toEqual([]);

    ha.flip(true);
    expect(show(menu)).toHaveLength(1);
  });

  it("closes the dialog", async () => {
    at("/config/automation/edit/hall");
    const ha = home(HALL);
    const { page, menu } = editor("automation", "hall");
    follow(page);
    await settle();
    select(menu, show(menu)[0]);
    await settle();
    expect(dialogs()).toHaveLength(1);

    ha.flip(false);
    await settle();
    expect(dialogs()).toEqual([]);
  });

  it("is on in a Home Assistant without the store", async () => {
    at("/config/automation/edit/hall");
    const ha = home(HALL);
    ha.hass.connection.subscribeMessage.mockRejectedValueOnce(new Error());
    const { page, menu } = editor("automation", "hall");
    follow(page);
    await settle();

    expect(show(menu)).toHaveLength(1);
  });
});

describe("a dashboard somebody edits", () => {
  const night = { kind: "dashboard", key: "dash-night" };
  const lovelace = {
    editMode: true,
    mode: "storage",
    urlPath: "dash-night",
    rawConfig: {},
  };

  it("has the line below the raw configuration editor", async () => {
    at("/dash-night/lights");
    const ha = home({ "dash-night": night });
    const { page, menu, edit } = dashboard(lovelace);
    follow(page);
    await settle();

    const [line] = show(menu);
    expect(edit.nextElementSibling).toBe(line);
    select(menu, line);
    await settle();
    expect(ha.asked("spook/editor/handoff")).toEqual([
      { type: "spook/editor/handoff", ...night },
    ]);
  });

  it.each([{ editMode: false }, { mode: "yaml" }, { mode: "generated" }])(
    "has no line with %s",
    async (other) => {
      at("/dash-night/lights");
      home({ "dash-night": night });
      const { page, menu } = dashboard({ ...lovelace, ...other });
      follow(page);
      await settle();

      expect(show(menu)).toEqual([]);
    },
  );

  it("has no line before the first save, and has one after it", async () => {
    at("/dash-night/lights");
    const documents: Documents = {};
    home(documents);
    const { page, menu } = dashboard(lovelace);
    follow(page);
    await settle();
    expect(show(menu)).toEqual([]);
    await settle();

    // Saved, and the answer to the first question about that was too early.
    Object.assign(page, { lovelace: { ...lovelace, rawConfig: {} } });
    follow(page);
    await settle();
    documents["dash-night"] = night;
    expect(show(menu)).toEqual([]);
    await settle();
    expect(show(menu)).toHaveLength(1);
  });
});

describe("a list", () => {
  const DOCUMENTS = {
    "scene.movie": { kind: "scene", key: "17" },
    "scene.morning": { kind: "scene", key: "18" },
  };

  /** One menu for all rows, at the button it opened from. */
  function oneMenu() {
    const page = document.createElement("ha-scene-dashboard");
    document.body.append(page);
    const menu = menuIn(page, item("rename"), divider(), item("delete"));
    menu.id = "overflow-menu";
    const open = (entityId: string) =>
      show(
        Object.assign(menu, {
          anchorElement: { scene: { entity_id: entityId } },
        }),
      );
    return { page, menu, open };
  }

  /** A menu in every row, which keeps its events to itself. */
  function menuPerRow(entityId: string) {
    const page = document.createElement("ha-scene-dashboard");
    document.body.append(page);
    const row = Object.assign(document.createElement("div"), {
      className: "mdc-data-table__row",
      rowId: entityId,
    });
    page.attachShadow({ mode: "open" }).append(row);
    const button = document.createElement("ha-icon-overflow-menu");
    button.addEventListener("wa-show", (event) => event.stopPropagation());
    row.append(button);
    const menu = menuIn(button, item(""), divider(), item(""));
    return { page, menu };
  }

  it("has the line at the end of the first group, for the row it is about", async () => {
    at("/config/scene/dashboard");
    const ha = home(DOCUMENTS);
    const { page, menu, open } = oneMenu();
    follow(page);
    await settle();

    expect(open("scene.movie")).toHaveLength(1);
    const [line] = open("scene.morning");
    expect(line.nextElementSibling?.localName).toBe("wa-divider");
    expect(menu.querySelectorAll(LINE)).toHaveLength(1);

    expect(select(menu, line)).toBe(false);
    await settle();
    expect(ha.asked("spook/editor/handoff")).toEqual([
      { type: "spook/editor/handoff", kind: "scene", key: "18" },
    ]);
    expect(dialogs()[0].textContent).toContain("saved");
  });

  it("takes the line off for a row Spook cannot open", async () => {
    at("/config/scene/dashboard");
    home(DOCUMENTS);
    const { page, open } = oneMenu();
    follow(page);
    await settle();

    expect(open("scene.movie")).toHaveLength(1);
    expect(open("scene.by_hand")).toEqual([]);
  });

  it("works with a menu in every row too", async () => {
    at("/config/scene/dashboard");
    home(DOCUMENTS);
    const { page, menu } = menuPerRow("scene.movie");
    follow(page);
    await settle();

    expect(show(menu)).toHaveLength(1);
  });

  it("stays out of menus it does not know, without a word", async () => {
    at("/config/scene/dashboard");
    const error = vi.spyOn(console, "error");
    home(DOCUMENTS);
    const { page, menu, open } = oneMenu();
    const filters = menuIn(page, item("a"), divider(), item("b"));
    const elsewhere = document.createElement("ha-dropdown");
    document.body.append(elsewhere);
    follow(page);
    await settle();

    expect(show(filters)).toEqual([]);
    expect(show(elsewhere)).toEqual([]);
    menu.querySelector("wa-divider")!.remove();
    expect(open("scene.movie")).toEqual([]);
    expect(show(Object.assign(menu, { anchorElement: undefined }))).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });
});

it("opens nothing when the page is another one by then", async () => {
  at("/config/automation/edit/hall");
  home(HALL);
  const { page, menu } = editor("automation", "hall");
  follow(page);
  await settle();

  select(menu, show(menu)[0]);
  at("/config/automation/dashboard");
  await settle();

  expect(dialogs()).toEqual([]);
});

it("offers the apps, and launches with the ticket alone", async () => {
  at("/config/automation/edit/hall");
  home(HALL);
  const { page, menu } = editor("automation", "hall");
  follow(page);
  await settle();
  select(menu, show(menu)[0]);
  await settle();

  document.querySelector<HTMLButtonElement>("dialog button")!.onclick!(trusted);

  expect(location.assign).toHaveBeenCalledExactlyOnceWith(
    `vscode://frenck.spook/open?ticket=${TICKET}`,
  );
});
