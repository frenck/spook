import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { iconHelpers, type IconSetDefinition } from "../src/icon-loader";

const ICONS = {
  icons: [
    { name: "boat", path: "M2 20h20l-3-6H5z", viewBox: "0 0 24 24" },
    { name: "shed", path: "M0 0h48v32z", viewBox: "0 0 48 32" },
    {
      name: "duo",
      path: "M1 1z",
      secondaryPath: "M0 0z",
      viewBox: "0 0 24 24",
    },
  ],
};

type Event = typeof ICONS | { not_loaded: true };

// The connection of the page, as far as the set uses it: subscriptions,
// each answered with the set as it is now, and a `ready` on a reconnect.
let current: Event = ICONS;
let latest: ((event: Event) => void) | undefined;
const ready = new Set<() => void>();
const stop = vi.fn(() => Promise.resolve());
const subscribeMessage = vi.fn();

const answerWithTheSet = (callback: (event: Event) => void) => {
  latest = callback;
  // The result first, the first event after it, like Home Assistant.
  setTimeout(() => {
    callback(current);
  }, 0);
  return Promise.resolve(stop);
};

/** Sends an event on the subscription that is open, and lets it land. */
const send = async (event: Event): Promise<void> => {
  current = event;
  latest?.(event);
  await Promise.resolve();
};

/** What happens to the connection after Home Assistant came back. */
const reconnect = () => {
  for (const listener of ready) {
    listener();
  }
};

// A fresh copy of the set for every test: it keeps what it was told for as
// long as the page is open.
const localSet = async (): Promise<IconSetDefinition> => {
  vi.resetModules();
  return (await import("../src/icons/my")).default;
};

beforeEach(() => {
  current = ICONS;
  latest = undefined;
  ready.clear();
  stop.mockClear();
  subscribeMessage.mockReset();
  subscribeMessage.mockImplementation(answerWithTheSet);
  window.hassConnection = Promise.resolve({
    conn: {
      subscribeMessage,
      addEventListener: (_type: string, listener: () => void) => {
        ready.add(listener);
      },
      removeEventListener: (_type: string, listener: () => void) => {
        ready.delete(listener);
      },
    },
  } as never);
});

afterEach(() => {
  delete window.hassConnection;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the my: icons", () => {
  it("draws an icon from the folder, with its own view box", async () => {
    const helpers = iconHelpers(await localSet());

    expect(await helpers.getIcon("shed")).toEqual({
      path: "M0 0h48v32z",
      viewBox: "0 0 48 32",
    });
    expect(subscribeMessage).toHaveBeenCalledWith(
      expect.any(Function),
      { type: "spook/local_icons/subscribe" },
      { resubscribe: false },
    );
  });

  it("draws the light layer of a duotone icon", async () => {
    const helpers = iconHelpers(await localSet());

    expect(await helpers.getIcon("duo")).toEqual({
      path: "M1 1z",
      secondaryPath: "M0 0z",
      viewBox: "0 0 24 24",
    });
  });

  it("subscribes once for the icons and the picker together", async () => {
    const helpers = iconHelpers(await localSet());

    expect(await helpers.getIconList?.()).toEqual([
      { name: "boat" },
      { name: "shed" },
      { name: "duo" },
    ]);
    await helpers.getIcon("boat");
    await helpers.getIcon("shed");
    expect(subscribeMessage).toHaveBeenCalledTimes(1);
  });

  it("hands the picker the keywords from the file", async () => {
    current = {
      icons: [
        { ...ICONS.icons[0], keywords: ["sailing", "harbour-town"] },
        ICONS.icons[1],
      ],
    } as typeof ICONS;
    const helpers = iconHelpers(await localSet());

    expect(await helpers.getIconList?.()).toEqual([
      { name: "boat", keywords: ["sailing", "harbour-town"] },
      { name: "shed" },
    ]);
  });

  it("draws a renamed icon for its old name, without listing it", async () => {
    current = {
      icons: [
        { ...ICONS.icons[0], name: "sailboat", aliases: ["boat", "shed"] },
        ICONS.icons[1],
      ],
    } as typeof ICONS;
    const helpers = iconHelpers(await localSet());

    expect(await helpers.getIcon("boat")).toEqual({
      path: "M2 20h20l-3-6H5z",
      viewBox: "0 0 24 24",
    });
    // An icon of that name wins over an old name of another.
    expect(await helpers.getIcon("shed")).toEqual({
      path: "M0 0h48v32z",
      viewBox: "0 0 48 32",
    });
    expect(await helpers.getIconList?.()).toEqual([
      { name: "sailboat" },
      { name: "shed" },
    ]);
  });

  it("draws a change the next time an icon is asked for", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const helpers = iconHelpers(await localSet());
    await helpers.getIcon("boat");

    // The boat is saved with a new drawing, the shed is removed.
    await send({
      icons: [{ ...ICONS.icons[0], path: "M3 21z" }, ICONS.icons[2]],
    } as typeof ICONS);

    expect((await helpers.getIcon("boat")).path).toBe("M3 21z");
    expect(await helpers.getIcon("shed")).toEqual({ path: "" });
    expect(await helpers.getIconList?.()).toEqual([
      { name: "boat" },
      { name: "duo" },
    ]);
    expect(subscribeMessage).toHaveBeenCalledTimes(1);
  });

  it("subscribes again after a reconnect, for what changed meanwhile", async () => {
    vi.useFakeTimers();
    const helpers = iconHelpers(await localSet());
    const icon = helpers.getIcon("boat");
    await vi.advanceTimersByTimeAsync(0);
    await icon;

    current = {
      icons: [{ ...ICONS.icons[0], path: "M3 21z" }],
    } as typeof ICONS;
    reconnect();
    await vi.advanceTimersByTimeAsync(0);

    expect(subscribeMessage).toHaveBeenCalledTimes(2);
    expect(stop).toHaveBeenCalledTimes(1);
    expect((await helpers.getIcon("boat")).path).toBe("M3 21z");
  });

  it("keeps the icons while Spook reloads, and follows again after", async () => {
    vi.useFakeTimers();
    const helpers = iconHelpers(await localSet());
    const icon = helpers.getIcon("boat");
    await vi.advanceTimersByTimeAsync(0);
    await icon;

    // Spook unloads: the last event says so. Asked meanwhile, it refuses.
    subscribeMessage.mockRejectedValueOnce({ code: "not_loaded" });
    await send({ not_loaded: true });
    expect((await helpers.getIcon("boat")).path).toBe("M2 20h20l-3-6H5z");

    await vi.advanceTimersByTimeAsync(2000);
    expect(subscribeMessage).toHaveBeenCalledTimes(2);

    current = {
      icons: [{ ...ICONS.icons[0], path: "M3 21z" }],
    } as typeof ICONS;
    await vi.advanceTimersByTimeAsync(2100);
    expect(subscribeMessage).toHaveBeenCalledTimes(3);
    expect((await helpers.getIcon("boat")).path).toBe("M3 21z");
  });

  it("waits out a reload of Spook, for the icon that asked", async () => {
    vi.useFakeTimers();
    subscribeMessage.mockRejectedValueOnce({
      code: "not_loaded",
      message: "reloading",
    });
    const helpers = iconHelpers(await localSet());

    const icon = helpers.getIcon("boat");
    await vi.advanceTimersByTimeAsync(2100);
    expect((await icon).path).toBe("M2 20h20l-3-6H5z");
  });

  it("gives up on a reload that takes too long", async () => {
    vi.useFakeTimers();
    subscribeMessage.mockRejectedValue({ code: "not_loaded" });
    const helpers = iconHelpers(await localSet());

    const icon = expect(helpers.getIcon("boat")).rejects.toMatchObject({
      code: "not_loaded",
    });
    await vi.advanceTimersByTimeAsync(8000);
    await icon;
    expect(subscribeMessage).toHaveBeenCalledTimes(5);
    expect(ready.size).toBe(0);
  });

  it("asks again after a failure", async () => {
    subscribeMessage.mockRejectedValueOnce({
      code: "unknown_error",
      message: "oops",
    });
    const helpers = iconHelpers(await localSet());

    await expect(helpers.getIcon("boat")).rejects.toMatchObject({
      code: "unknown_error",
    });
    expect((await helpers.getIcon("boat")).path).toBe("M2 20h20l-3-6H5z");
  });

  it("draws nothing for a file that is not there, and says so", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const helpers = iconHelpers(await localSet());

    expect(await helpers.getIcon("baot")).toEqual({ path: "" });
    expect(warn).toHaveBeenCalledWith("Spook has no icon called my:baot");
  });
});
