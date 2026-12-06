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

const sendMessagePromise = vi.fn();

// A fresh copy of the set for every test: it keeps what it was told for as
// long as the page is open.
const localSet = async (): Promise<IconSetDefinition> => {
  vi.resetModules();
  return (await import("../src/icons/my")).default;
};

beforeEach(() => {
  sendMessagePromise.mockReset();
  window.hassConnection = Promise.resolve({ conn: { sendMessagePromise } });
});

afterEach(() => {
  delete window.hassConnection;
  vi.restoreAllMocks();
});

describe("the my: icons", () => {
  it("draws an icon from the folder, with its own view box", async () => {
    sendMessagePromise.mockResolvedValue(ICONS);
    const helpers = iconHelpers(await localSet());

    expect(await helpers.getIcon("shed")).toEqual({
      path: "M0 0h48v32z",
      viewBox: "0 0 48 32",
    });
    expect(sendMessagePromise).toHaveBeenCalledWith({
      type: "spook/local_icons/list",
    });
  });

  it("draws the light layer of a duotone icon", async () => {
    sendMessagePromise.mockResolvedValue(ICONS);
    const helpers = iconHelpers(await localSet());

    expect(await helpers.getIcon("duo")).toEqual({
      path: "M1 1z",
      secondaryPath: "M0 0z",
      viewBox: "0 0 24 24",
    });
  });

  it("asks once for the icons and the picker together", async () => {
    sendMessagePromise.mockResolvedValue(ICONS);
    const helpers = iconHelpers(await localSet());

    expect(await helpers.getIconList?.()).toEqual([
      { name: "boat" },
      { name: "shed" },
      { name: "duo" },
    ]);
    await helpers.getIcon("boat");
    await helpers.getIcon("shed");
    expect(sendMessagePromise).toHaveBeenCalledTimes(1);
  });

  it("hands the picker the keywords from the file", async () => {
    sendMessagePromise.mockResolvedValue({
      icons: [
        { ...ICONS.icons[0], keywords: ["sailing", "harbour-town"] },
        ICONS.icons[1],
      ],
    });
    const helpers = iconHelpers(await localSet());

    expect(await helpers.getIconList?.()).toEqual([
      { name: "boat", keywords: ["sailing", "harbour-town"] },
      { name: "shed" },
    ]);
  });

  it("draws a renamed icon for its old name, without listing it", async () => {
    sendMessagePromise.mockResolvedValue({
      icons: [
        { ...ICONS.icons[0], name: "sailboat", aliases: ["boat", "shed"] },
        ICONS.icons[1],
      ],
    });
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

  it("waits out a reload of Spook, for the icon that asked", async () => {
    vi.useFakeTimers();
    sendMessagePromise
      .mockRejectedValueOnce({ code: "not_loaded", message: "reloading" })
      .mockResolvedValue(ICONS);
    const helpers = iconHelpers(await localSet());

    const icon = helpers.getIcon("boat");
    await vi.advanceTimersByTimeAsync(2000);
    expect((await icon).path).toBe("M2 20h20l-3-6H5z");
    vi.useRealTimers();
  });

  it("gives up on a reload that takes too long", async () => {
    vi.useFakeTimers();
    sendMessagePromise.mockRejectedValue({ code: "not_loaded" });
    const helpers = iconHelpers(await localSet());

    const icon = expect(helpers.getIcon("boat")).rejects.toMatchObject({
      code: "not_loaded",
    });
    await vi.advanceTimersByTimeAsync(8000);
    await icon;
    expect(sendMessagePromise).toHaveBeenCalledTimes(5);
    vi.useRealTimers();
  });

  it("asks again after a failure", async () => {
    sendMessagePromise
      .mockRejectedValueOnce({ code: "unknown_error", message: "oops" })
      .mockResolvedValue(ICONS);
    const helpers = iconHelpers(await localSet());

    await expect(helpers.getIcon("boat")).rejects.toMatchObject({
      code: "unknown_error",
    });
    expect((await helpers.getIcon("boat")).path).toBe("M2 20h20l-3-6H5z");
  });

  it("draws nothing for a file that is not there, and says so", async () => {
    sendMessagePromise.mockResolvedValue(ICONS);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const helpers = iconHelpers(await localSet());

    expect(await helpers.getIcon("baot")).toEqual({ path: "" });
    expect(warn).toHaveBeenCalledWith("Spook has no icon called my:baot");
  });
});
