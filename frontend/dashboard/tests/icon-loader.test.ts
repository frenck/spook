import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chunkFor,
  defineIconSet,
  iconHelpers,
  registerIconSets,
  type IconChunk,
  type IconPaths,
} from "../src/icon-loader";

const chunk = (from: string, paths: IconPaths): IconChunk => ({
  from,
  load: vi.fn(async () => ({ default: paths })),
});

beforeEach(() => {
  delete window.customIcons;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("chunkFor", () => {
  const chunks = [chunk("", {}), chunk("g", {}), chunk("p", {})];

  it("picks the last chunk that starts at or before the name", () => {
    expect(chunkFor(chunks, "apple")).toBe(chunks[0]);
    expect(chunkFor(chunks, "g")).toBe(chunks[1]);
    expect(chunkFor(chunks, "ghost")).toBe(chunks[1]);
    expect(chunkFor(chunks, "puzzled")).toBe(chunks[2]);
    expect(chunkFor(chunks, "zzz")).toBe(chunks[2]);
  });

  it("finds nothing before the first chunk", () => {
    expect(chunkFor([chunk("b", {})], "a")).toBeUndefined();
  });
});

describe("iconHelpers", () => {
  it("draws an icon from its chunk, loading that chunk once", async () => {
    const first = chunk("", { ghost: "M1 1Z", happy: "M2 2Z" });
    const second = chunk("p", { puzzled: "M3 3Z" });
    const helpers = iconHelpers(
      defineIconSet({
        prefix: "test",
        list: async () => [],
        chunks: [first, second],
      }),
    );

    expect(await helpers.getIcon("ghost")).toEqual({ path: "M1 1Z" });
    expect(await helpers.getIcon("happy")).toEqual({ path: "M2 2Z" });
    expect(first.load).toHaveBeenCalledTimes(1);
    expect(second.load).not.toHaveBeenCalled();
  });

  it("hands over the view box of the set", async () => {
    const helpers = iconHelpers(
      defineIconSet({
        prefix: "test",
        viewBox: "0 0 256 256",
        list: async () => [],
        chunks: [chunk("", { ghost: "M1 1Z" })],
      }),
    );

    expect(await helpers.getIcon("ghost")).toEqual({
      path: "M1 1Z",
      viewBox: "0 0 256 256",
    });
  });

  it("hands over the view box of an icon that has its own", async () => {
    const helpers = iconHelpers(
      defineIconSet({
        prefix: "test",
        list: async () => [],
        chunks: [
          chunk("", {
            boat: { path: "M1 1Z", viewBox: "0 0 48 32" },
            ghost: "M2 2Z",
          }),
        ],
      }),
    );

    expect(await helpers.getIcon("boat")).toEqual({
      path: "M1 1Z",
      viewBox: "0 0 48 32",
    });
    expect(await helpers.getIcon("ghost")).toEqual({ path: "M2 2Z" });
  });

  it("keeps the view box of the set for an icon without one", async () => {
    const helpers = iconHelpers(
      defineIconSet({
        prefix: "test",
        viewBox: "0 0 256 256",
        list: async () => [],
        chunks: [chunk("", { boat: { path: "M1 1Z", viewBox: undefined } })],
      }),
    );

    expect(await helpers.getIcon("boat")).toEqual({
      path: "M1 1Z",
      viewBox: "0 0 256 256",
    });
  });

  it("draws nothing for a name it does not have, and says so once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const helpers = iconHelpers(
      defineIconSet({
        prefix: "test",
        list: async () => [],
        chunks: [chunk("", { ghost: "M1 1Z" })],
      }),
    );

    expect(await helpers.getIcon("gohst")).toEqual({ path: "" });
    expect(await helpers.getIcon("gohst")).toEqual({ path: "" });
    // Not an icon, even though every object has one.
    expect(await helpers.getIcon("constructor")).toEqual({ path: "" });

    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith("Spook has no icon called test:gohst");
  });

  it("tries a chunk again after it failed to load", async () => {
    const flaky: IconChunk = {
      from: "",
      load: vi
        .fn()
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValue({ default: { ghost: "M1 1Z" } }),
    };
    const helpers = iconHelpers(
      defineIconSet({ prefix: "test", list: async () => [], chunks: [flaky] }),
    );

    await expect(helpers.getIcon("ghost")).rejects.toThrow("offline");
    expect(await helpers.getIcon("ghost")).toEqual({ path: "M1 1Z" });
    expect(flaky.load).toHaveBeenCalledTimes(2);
  });

  it("loads where the chunks start with the first icon, once", async () => {
    const chunks = vi.fn(async () => [chunk("", { ghost: "M1 1Z" })]);
    const helpers = iconHelpers(
      defineIconSet({ prefix: "test", list: async () => [], chunks }),
    );

    // Not on every page: only once an icon of the set is asked for.
    expect(chunks).not.toHaveBeenCalled();

    expect(await helpers.getIcon("ghost")).toEqual({ path: "M1 1Z" });
    expect(await helpers.getIcon("ghost")).toEqual({ path: "M1 1Z" });
    expect(chunks).toHaveBeenCalledTimes(1);
  });

  it("tries where the chunks start again after it failed to load", async () => {
    const chunks = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue([chunk("", { ghost: "M1 1Z" })]);
    const helpers = iconHelpers(
      defineIconSet({ prefix: "test", list: async () => [], chunks }),
    );

    await expect(helpers.getIcon("ghost")).rejects.toThrow("offline");
    expect(await helpers.getIcon("ghost")).toEqual({ path: "M1 1Z" });
    expect(chunks).toHaveBeenCalledTimes(2);
  });

  it("hands the list to the picker", async () => {
    const list = [{ name: "ghost", keywords: ["boo"] }];
    const helpers = iconHelpers(
      defineIconSet({ prefix: "test", list: async () => list, chunks: [] }),
    );

    expect(await helpers.getIconList?.()).toBe(list);
  });
});

describe("registerIconSets", () => {
  const set = defineIconSet({
    prefix: "test",
    list: async () => [],
    chunks: [chunk("", { ghost: "M1 1Z" })],
  });

  it("adds to the object the frontend already holds", () => {
    const theirs = { mdx: { getIcon: async () => ({ path: "" }) } };
    window.customIcons = theirs;

    registerIconSets({ "./icons/test.ts": set });

    expect(window.customIcons).toBe(theirs);
    expect(Object.keys(theirs)).toEqual(["mdx", "test"]);
  });

  it("makes the object when the frontend has not yet", async () => {
    registerIconSets({ "./icons/test.ts": set });

    expect(await window.customIcons?.test.getIcon("ghost")).toEqual({
      path: "M1 1Z",
    });
  });

  it("leaves a prefix that is there already alone", () => {
    registerIconSets({ "./icons/test.ts": set });
    const first = window.customIcons?.test;

    registerIconSets({ "./icons/test.ts": set });

    expect(window.customIcons?.test).toBe(first);
  });
});
