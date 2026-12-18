import { afterEach, expect, it, vi } from "vitest";
import { startIconProvider } from "../src/editor-icon-provider";
import { editorIcons } from "../src/editor-icons";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const getIcon = async () => ({ path: "M0 0Z" });

it("leaves built-in sets to Spook and does not wait forever for a custom set", async () => {
  vi.useFakeTimers();
  const skip = vi.fn();
  vi.stubGlobal("customIcons", {
    mdi: { getIconList: skip },
    my: { getIconList: skip },
    spook: { getIconList: skip },
    good: {
      getIcon,
      getIconList: async () => [
        { name: "light", keywords: ["bulb"] },
        { name: "bad/name" },
      ],
    },
    bad: {
      getIconList() {
        throw Error("broken");
      },
    },
    never: { getIconList: () => new Promise(() => {}) },
  });
  const result = editorIcons(null);
  await vi.advanceTimersByTimeAsync(1700);
  expect(await result).toEqual({ "good:light": ["bulb"] });
  expect(skip).not.toHaveBeenCalled();
});

it("returns requested path data only, preferring current sets over legacy ones", async () => {
  const legacy = vi.fn(getIcon);
  vi.stubGlobal("customIcons", {
    set: {
      getIcon: async () => ({
        path: "M1 1Z",
        secondaryPath: "M2 2Z",
        viewBox: "0 0 48 48",
        other: "ignore",
      }),
    },
  });
  vi.stubGlobal("customIconsets", { set: legacy, old: legacy, mdi: legacy });
  expect(
    await editorIcons([
      "set:one",
      "old:two",
      "mdi:lamp",
      "set:extra:name",
      "missing:lamp",
    ]),
  ).toEqual({
    "set:one": { path: "M1 1Z", secondaryPath: "M2 2Z", viewBox: "0 0 48 48" },
    "old:two": { path: "M0 0Z" },
  });
  expect(legacy).toHaveBeenCalledExactlyOnceWith("two");
});

it("only subscribes as admin and answers requests on the same connection", async () => {
  const subscribeMessage = vi.fn();
  const sendMessagePromise = vi
    .fn()
    .mockResolvedValueOnce({ is_admin: false })
    .mockResolvedValue({ is_admin: true });
  const addEventListener = vi.fn();
  const conn = {
    subscribeMessage,
    sendMessagePromise,
    addEventListener,
    removeEventListener: vi.fn(),
    subscribeEvents: vi.fn(),
  };
  const getIconList = vi.fn().mockResolvedValue([{ name: "lamp" }]);
  vi.stubGlobal("customIcons", { demo: { getIconList, getIcon } });
  startIconProvider(conn);
  await Promise.resolve();
  expect(subscribeMessage).not.toHaveBeenCalled();
  addEventListener.mock.calls[0][1]();
  await Promise.resolve();
  startIconProvider(conn);
  expect(subscribeMessage).toHaveBeenCalledExactlyOnceWith(
    expect.any(Function),
    { type: "spook/editor/icon_provider" },
    { resubscribe: false },
  );
  expect(getIconList).not.toHaveBeenCalled();
  subscribeMessage.mock.calls[0][0]({ request_id: "abc", names: null });
  await vi.waitFor(() =>
    expect(sendMessagePromise).toHaveBeenCalledWith({
      type: "spook/editor/icon_response",
      request_id: "abc",
      icons: { "demo:lamp": [] },
    }),
  );
  vi.useFakeTimers();
  subscribeMessage.mock.calls[0][0]({ not_loaded: true });
  await vi.advanceTimersByTimeAsync(5000);
  expect(subscribeMessage).toHaveBeenCalledTimes(2);
});
