import { flushPromises } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeHass } from "../../shared/tests/fake-hass";

const REPAIR = { domain: "hue", issue_id: "bridge_gone" };
const PAGE = "/config/repairs?historyBack=1";

type Step = "ok" | "fails" | "hangs";

const step = (how: Step) => async () => {
  if (how === "fails") {
    throw new Error("Failed to fetch dynamically imported module");
  }
  if (how === "hangs") {
    await new Promise(() => {});
  }
};

/*
 * The page around the panel's iframe, as far as opening a repair reaches
 * into it: the routers that load the rows of the Repairs page, and the rows,
 * which ask for a dialog when one is pressed.
 */
const homeAssistant = ({
  loaded = false,
  settings = "ok",
  dialog = "ok",
  asks = true,
  issues = [REPAIR],
}: {
  /** A page loaded the rows already. */
  loaded?: boolean;
  /** Loading the rows. */
  settings?: Step;
  /** Loading the dialog a row asks for. */
  dialog?: Step;
  /** Whether a pressed row asks for a dialog at all. */
  asks?: boolean;
  issues?: object[];
} = {}) => {
  let defined = loaded;
  const loadConfig = vi.fn(step(settings));
  const loadRepairs = vi.fn(async () => {
    defined = true;
  });
  const detail = { dialogTag: "dialog-x", dialogImport: vi.fn(step(dialog)) };

  const rows = () => {
    const element = document.createElement("div") as unknown as HTMLElement & {
      repairsIssues: object[];
    };
    const root = element.attachShadow({ mode: "open" });
    Object.defineProperty(element, "updateComplete", {
      get: async () => {
        const drawn = element.repairsIssues.map((issue) => {
          const row = Object.assign(document.createElement("button"), {
            issue,
          });
          row.addEventListener("click", () => {
            if (asks) {
              element.dispatchEvent(
                new CustomEvent("show-dialog", {
                  bubbles: true,
                  composed: true,
                  detail,
                }),
              );
            }
          });
          return row;
        });
        root.replaceChildren(...drawn);
      },
    });
    return element;
  };

  const make = vi.fn((tag: string) => {
    if (tag === "ha-panel-config") {
      return { routerOptions: { routes: { repairs: { load: loadRepairs } } } };
    }
    return rows();
  });

  const resolver = Object.assign(
    document.createElement("partial-panel-resolver"),
    { routerOptions: { routes: { config: { load: loadConfig } } } },
  );
  const navigate = vi.fn();
  const customPanel = Object.assign(document.createElement("div"), {
    navigate,
  });
  resolver.append(customPanel);
  document.body.append(resolver);

  const shown = vi.fn();
  resolver.addEventListener("show-dialog", (event) =>
    shown((event as CustomEvent).detail),
  );

  const main = Object.assign(new EventTarget(), {
    location: { href: "http://home/spook/repairs/findings" },
    customPanel,
    customElements: { get: () => (defined ? class {} : undefined) },
    document: { createElement: make },
    CustomEvent,
  });
  vi.spyOn(window, "parent", "get").mockReturnValue(
    main as unknown as Window & typeof globalThis,
  );

  const hass = fakeHass({ callWS: vi.fn(async () => ({ issues })) as never });
  return {
    hass,
    main,
    customPanel,
    navigate,
    shown,
    detail,
    loadConfig,
    loadRepairs,
  };
};

const press = (init: MouseEventInit = {}) => {
  const button = document.createElement("button");
  document.body.append(button);
  const event = new MouseEvent("click", { cancelable: true, ...init });
  // Followed the way a button does it: from its own listener.
  const follow = async (hass: ReturnType<typeof fakeHass>, repair = REPAIR) => {
    const { followRepair } = await import("../src/home-assistant-repairs");
    let followed: Promise<void> | undefined;
    button.addEventListener("click", (each) => {
      followed = followRepair(each, hass, repair);
    });
    button.dispatchEvent(event);
    return followed;
  };
  return { button, event, follow };
};

beforeEach(() => {
  vi.resetModules();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a repair in Home Assistant's own dialog", () => {
  it("loads the rows when no page did, and opens what the row asks for", async () => {
    const { hass, navigate, shown, detail, loadConfig, loadRepairs } =
      homeAssistant();
    const { event, follow } = press();

    await follow(hass);

    expect(loadConfig).toHaveBeenCalledOnce();
    expect(loadRepairs).toHaveBeenCalledOnce();
    expect(shown).toHaveBeenCalledExactlyOnceWith(detail);
    expect(navigate).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
    // The dialogs leave a button without its text otherwise.
    expect(hass.loadFragmentTranslation).toHaveBeenCalledWith("config");
    expect(hass.loadBackendTranslation).toHaveBeenCalledWith("issues", "hue");
  });

  it("loads nothing again when a page did already", async () => {
    const { hass, shown, loadConfig } = homeAssistant({ loaded: true });

    await press().follow(hass);

    expect(loadConfig).not.toHaveBeenCalled();
    expect(shown).toHaveBeenCalledOnce();
  });

  it("keeps the rows of one repair only, out of sight", async () => {
    const { hass, customPanel, shown } = homeAssistant({
      issues: [{ domain: "hue", issue_id: "other" }, REPAIR],
    });

    await press().follow(hass);

    expect(shown).toHaveBeenCalledOnce();
    const rows = customPanel.lastElementChild as HTMLElement & {
      repairsIssues: object[];
    };
    expect(rows.hidden).toBe(true);
    expect(rows.repairsIssues).toEqual([REPAIR]);
  });

  it("opens one dialog for two quick presses", async () => {
    const { hass, shown } = homeAssistant();

    const second = press();
    await Promise.all([press().follow(hass), second.follow(hass)]);

    expect(shown).toHaveBeenCalledOnce();
    // Nor does the second one leave the panel by its link.
    expect(second.event.defaultPrevented).toBe(true);
  });

  it("has a second press on the same repair wait for the first", async () => {
    const { hass, loadConfig } = homeAssistant();
    let loaded!: () => void;
    loadConfig.mockReturnValueOnce(
      new Promise((resolve) => {
        loaded = resolve;
      }),
    );

    const first = press().follow(hass);
    await flushPromises();
    const second = vi.fn();
    const followed = press().follow(hass).then(second);
    await flushPromises();
    // Done now, and the button would say it is not busy anymore.
    expect(second).not.toHaveBeenCalled();

    loaded();
    await Promise.all([first, followed]);
    expect(second).toHaveBeenCalledOnce();
  });

  it("opens the newest when another repair is pressed while one loads", async () => {
    const other = { domain: "hue", issue_id: "other" };
    const { hass, customPanel, navigate, shown, loadConfig } = homeAssistant({
      issues: [REPAIR, other],
    });
    let loaded!: () => void;
    loadConfig.mockReturnValue(
      new Promise((resolve) => {
        loaded = resolve;
      }),
    );

    const first = press().follow(hass);
    await flushPromises();
    const second = press().follow(hass, other);
    await first;
    loaded();
    await second;
    await flushPromises();

    expect(shown).toHaveBeenCalledOnce();
    expect(customPanel.lastElementChild).toHaveProperty("repairsIssues", [
      other,
    ]);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("gives the focus back to what was pressed, once", async () => {
    const { hass } = homeAssistant();
    const { button, follow } = press();
    await follow(hass);
    expect(document.activeElement).not.toBe(button);

    window.dispatchEvent(new Event("focus"));
    expect(document.activeElement).toBe(button);

    button.blur();
    window.dispatchEvent(new Event("focus"));
    expect(document.activeElement).not.toBe(button);
  });
});

describe("a repair that does not open", () => {
  it.each([
    ["the rows do not load", { settings: "fails" }],
    ["the dialog does not load", { dialog: "fails" }],
    ["the repair is gone", { issues: [] }],
  ] as const)("goes to the Repairs page when %s", async (_, options) => {
    const { hass, navigate, shown } = homeAssistant({
      ...options,
      issues: "issues" in options ? [] : [REPAIR],
    });

    await press().follow(hass);

    expect(navigate).toHaveBeenCalledExactlyOnceWith(PAGE);
    expect(shown).not.toHaveBeenCalled();
  });

  it("goes to the Repairs page when Home Assistant is built differently", async () => {
    const { hass, customPanel, navigate } = homeAssistant();
    document.body.append(customPanel);

    await press().follow(hass);

    expect(navigate).toHaveBeenCalledExactlyOnceWith(PAGE);
  });

  it.each([
    ["the rows never load", { settings: "hangs" }],
    ["the dialog never loads", { dialog: "hangs" }],
    ["the row asks for no dialog", { asks: false }],
  ] as const)("does not wait forever when %s", async (_, options) => {
    vi.useFakeTimers();
    const { hass, customPanel, navigate, shown } = homeAssistant(options);

    const followed = press().follow(hass);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(navigate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    await followed;

    expect(navigate).toHaveBeenCalledExactlyOnceWith(PAGE);
    expect(shown).not.toHaveBeenCalled();
    // Nothing is left that could still open a dialog over that page.
    expect(customPanel.childElementCount).toBe(0);
  });

  it("opens no dialog over the Repairs page when it loads after all", async () => {
    vi.useFakeTimers();
    const { hass, navigate, shown, detail } = homeAssistant();
    let loaded!: () => void;
    detail.dialogImport.mockReturnValueOnce(
      new Promise((resolve) => {
        loaded = resolve;
      }),
    );

    const followed = press().follow(hass);
    await vi.advanceTimersByTimeAsync(11_000);
    await followed;
    expect(navigate).toHaveBeenCalledExactlyOnceWith(PAGE);

    loaded();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(shown).not.toHaveBeenCalled();
  });

  it.each(["location-changed", "popstate"])(
    "leaves somebody alone who went elsewhere while it loaded, by %s",
    async (moved) => {
      vi.useFakeTimers();
      const { hass, main, customPanel, navigate, shown, loadConfig } =
        homeAssistant();
      let loaded!: () => void;
      loadConfig.mockReturnValueOnce(
        new Promise((resolve) => {
          loaded = resolve;
        }),
      );

      const followed = press().follow(hass);
      await vi.advanceTimersByTimeAsync(1_000);
      main.location.href = "http://home/spook/xray";
      main.dispatchEvent(new Event(moved));
      // Done at once, not after the timeout: the next press counts.
      await followed;
      loaded();
      await vi.advanceTimersByTimeAsync(20_000);

      expect(navigate).not.toHaveBeenCalled();
      expect(shown).not.toHaveBeenCalled();
      expect(customPanel.childElementCount).toBe(0);

      await press().follow(hass);
      expect(shown).toHaveBeenCalledOnce();
    },
  );

  it("opens the next one after a failure", async () => {
    const { hass, shown, loadConfig } = homeAssistant();
    loadConfig.mockRejectedValueOnce(new Error("offline"));

    await press().follow(hass);
    expect(shown).not.toHaveBeenCalled();

    await press().follow(hass);
    expect(shown).toHaveBeenCalledOnce();
  });
});

describe("a press that is not for the panel", () => {
  it.each([
    ["control", { ctrlKey: true }],
    ["command", { metaKey: true }],
    ["shift", { shiftKey: true }],
    ["the middle button", { button: 1 }],
  ])("leaves one with %s to the browser", async (_, init) => {
    const { hass, navigate, shown } = homeAssistant();
    const { event, follow } = press(init);

    await follow(hass);
    await flushPromises();

    expect(event.defaultPrevented).toBe(false);
    expect(shown).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("leaves one outside Home Assistant to the browser", async () => {
    const { event, follow } = press();

    await follow(fakeHass());

    expect(event.defaultPrevented).toBe(false);
  });
});
