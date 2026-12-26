/** X-ray's list: the home as a tree in words, and how a keyboard walks it. */
import type {
  XrayDevice,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VIEW_KEY } from "../src/composables/xray-view";
import { readHome } from "../src/xray";
import {
  LONG_ROOM,
  labelOf,
  listHome,
  onlyMarked,
  sentenceOf,
  visibleRows,
  walk,
  type ListArea,
  type ListBranch,
  type ListDevice,
  type ListFloor,
  type ListMore,
  type ListNode,
} from "../src/xray-list";
import { homeAssistant, mountPanel, xrayOverview } from "./home-assistant";

beforeEach(() => {
  window.localStorage.clear();
});
afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});
enableAutoUnmount(afterEach);

const device = (
  id: string,
  overrides: Partial<XrayDevice> = {},
): XrayDevice => ({
  id,
  name: id,
  kind: "device",
  integration: "zha",
  hub: null,
  part_of: null,
  same_as: [],
  state: "ok",
  battery: null,
  domain: null,
  integration_name: null,
  battery_low: false,
  area_inherited: false,
  area_from_whole: false,
  icon: null,
  twin_of: null,
  ...overrides,
});

/** Nine quiet devices, so the kids' room is long. */
const QUIET = Array.from({ length: 9 }, (_, index) => `quiet${index + 1}`);

/**
 * A home of two floors, a garden on no floor, and two devices without a
 * room. The kids' room is long, the living room has a bit of everything.
 */
const home = (): XrayOverview =>
  xrayOverview({
    floors: [
      {
        id: "up",
        name: "First floor",
        level: 1,
        icon: null,
        outside: false,
        position: 0,
        areas: ["kids", "office"],
      },
      {
        id: "down",
        name: "Ground floor",
        level: 0,
        icon: null,
        outside: false,
        position: 1,
        areas: ["living"],
      },
    ],
    areas: [
      {
        id: "kids",
        name: "Kids' room",
        floor: "up",
        icon: "mdi:teddy-bear",
        outside: false,
        outside_from: null,
        devices: ["button", "ceiling", ...QUIET],
      },
      {
        id: "office",
        name: "Office",
        floor: "up",
        icon: "mdi:desk",
        outside: false,
        outside_from: null,
        devices: ["console"],
      },
      {
        id: "living",
        name: "Living room",
        floor: "down",
        icon: "mdi:sofa-outline",
        outside: false,
        outside_from: null,
        devices: [
          "climate",
          "hue",
          "lamp",
          "plant",
          "tv",
          "tv_cast",
          "tv_remote",
        ],
      },
      {
        id: "garden",
        name: "Garden",
        floor: null,
        icon: null,
        outside: false,
        outside_from: null,
        devices: [],
      },
    ],
    devices: [
      device("button", {
        name: "Night light button",
        battery: 8,
        battery_low: true,
        hub: "zc",
      }),
      device("ceiling", { name: "Ceiling light", hub: "hue" }),
      ...QUIET.map((id) => device(id, { name: `Quiet ${id.slice(5)}` })),
      device("console", { name: "Game console", state: "disabled" }),
      device("climate", {
        name: "Climate sensor",
        battery: 12,
        battery_low: true,
      }),
      device("hue", { name: "Hue Bridge", kind: "hub", integration: "hue" }),
      device("lamp", { name: "Floor lamp", hub: "hue" }),
      device("plant", { name: "Plant sensor", state: "unavailable" }),
      device("tv", {
        name: "TV",
        integration: "webostv",
        integration_name: "LG webOS",
        same_as: ["tv_cast"],
      }),
      device("tv_cast", {
        name: "Living room TV",
        integration: "cast",
        integration_name: "Google Cast",
        same_as: ["tv"],
        twin_of: "tv",
        area_inherited: true,
        area_from_whole: false,
      }),
      device("tv_remote", {
        name: "TV remote",
        part_of: "tv_cast",
        area_inherited: true,
        area_from_whole: false,
      }),
      device("zc", { name: "Zigbee coordinator", kind: "hub" }),
      device("stray", { name: "Stray plug" }),
      device("weather", { name: "Forecast", kind: "service" }),
    ],
    no_room: ["stray", "zc"],
    services: ["weather"],
    counts: {
      floors: 2,
      areas: 4,
      devices: 21,
      things: 20,
      entities: 80,
      hubs: 2,
      no_room: 2,
      services: 1,
      unavailable: 1,
      disabled: 1,
    },
  });

/**
 * The ground floor marked outside, so its living room is outside by it,
 * and the garden on no floor marked itself.
 */
const outsideHome = (): XrayOverview => {
  const overview = home();
  overview.floors = overview.floors.map((floor) =>
    floor.id === "down" ? { ...floor, outside: true } : floor,
  );
  overview.areas = overview.areas.map((area) =>
    area.id === "living"
      ? { ...area, outside: true, outside_from: "floor" }
      : area.id === "garden"
        ? { ...area, outside: true, outside_from: "area" }
        : area,
  );
  return overview;
};

const listOf = (overview: XrayOverview) =>
  listHome(readHome(overview), overview);

/** What the harness's `localize` says: the key and its values. */
const t = (key: string, values?: Record<string, unknown>) =>
  values ? `${key} ${JSON.stringify(values)}` : key;
const list = (names: string[]) => names.join(" and ");

const find = (
  nodes: readonly ListNode[],
  key: string,
): ListNode | undefined => {
  for (const node of nodes) {
    if (node.key === key) {
      return node;
    }
    if ("children" in node) {
      const found = find(node.children, key);
      if (found) {
        return found;
      }
    }
    if (node.kind === "more") {
      const found = find(node.devices, key);
      if (found) {
        return found;
      }
    }
  }
  return undefined;
};

const deviceIn = (nodes: readonly ListNode[], id: string): ListDevice => {
  const found = find(nodes, `device:${id}`);
  if (found?.kind !== "device") {
    throw new Error(`No row for ${id}`);
  }
  return found;
};

const say = (nodes: readonly ListNode[], id: string) =>
  sentenceOf(deviceIn(nodes, id), t, list);

describe("the tree", () => {
  it("has the floors top down, then the areas on no floor, then no room yet", () => {
    const tree = listOf(home());

    expect(tree.map((node) => node.key)).toEqual([
      "floor:up",
      "floor:down",
      "loose",
      "no_room",
    ]);
    const [up] = tree as ListBranch[];
    expect(up!.children.map((child) => child.key)).toEqual([
      "area:kids",
      "area:office",
    ]);
    expect(find(tree, "loose")).toMatchObject({
      areas: 1,
      children: [{ key: "area:garden" }],
    });
  });

  it("says which floors and areas are outside, and keeps them where they are", () => {
    const tree = listOf(outsideHome());

    // Still a tree by floor: outside moves nothing, it only says.
    expect(tree.map((node) => node.key)).toEqual([
      "floor:up",
      "floor:down",
      "loose",
      "no_room",
    ]);
    const outside = (key: string) =>
      (find(tree, key) as ListFloor | ListArea).outside;
    expect(outside("floor:up")).toBe(false);
    expect(outside("area:office")).toBe(false);
    expect(outside("floor:down")).toBe(true);
    expect(outside("area:living")).toBe(true);
    expect(outside("area:garden")).toBe(true);
  });

  it("says outside first in the name of an outside row, and nothing in the others", () => {
    const tree = listOf(outsideHome());

    expect(labelOf(find(tree, "area:garden")!, t, list)).toBe(
      "Garden. xray.outside.title. xray.list.branch.empty",
    );
    expect(labelOf(find(tree, "floor:down")!, t, list)).toMatch(
      /^Ground floor\. xray\.outside\.title\. /,
    );
    expect(labelOf(find(tree, "area:office")!, t, list)).not.toContain(
      "xray.outside.title",
    );
  });

  it("puts the areas at the top when the home has no floors", () => {
    const overview = home();
    for (const area of overview.areas) {
      area.floor = null;
    }
    overview.floors = [];

    expect(listOf(overview).map((node) => node.key)).toEqual([
      "area:kids",
      "area:office",
      "area:living",
      "area:garden",
      "no_room",
    ]);
  });

  it("shows a twin as one row, seen by both integrations", () => {
    const overview = home();
    // The premise: the living room holds both halves of the TV.
    const living = overview.areas.find((area) => area.id === "living")!;
    expect(living.devices).toEqual(expect.arrayContaining(["tv", "tv_cast"]));

    const tree = listOf(overview);
    expect(find(tree, "device:tv_cast")).toBeUndefined();
    expect(deviceIn(tree, "tv").seenBy).toEqual(["LG webOS", "Google Cast"]);
    expect(say(tree, "tv")).toContain(
      'xray.list.device.twin {"integrations":"LG webOS and Google Cast"}',
    );
    // Counted once, like in the picture.
    expect((find(tree, "area:living") as ListArea).counts.devices).toBe(6);
  });

  it("leaves services out", () => {
    const tree = listOf(home());

    expect(find(tree, "device:weather")).toBeUndefined();
  });

  it("counts what needs a look under a branch, for its badges and sentence", () => {
    const tree = listOf(home());

    expect((find(tree, "floor:down") as ListBranch).counts).toEqual({
      devices: 6,
      unreachable: 1,
      low: 1,
      off: 0,
    });
    // A floor shows its size, and says the rest to a screen reader.
    expect(sentenceOf(find(tree, "floor:up")!, t, list)).toBe(
      'xray.list.branch.floor {"areas":2,"devices":12}',
    );
    expect(labelOf(find(tree, "floor:up")!, t, list)).toBe(
      'First floor. xray.list.branch.floor {"areas":2,"devices":12} xray.list.branch.low_one xray.list.branch.off_one',
    );
    expect(sentenceOf(find(tree, "area:garden")!, t, list)).toBe(
      "xray.list.branch.empty",
    );
  });
});

describe("the list and the picture", () => {
  it("count the same, also for a device that is not reachable and low", () => {
    const overview = home();
    // The premise: the plant sensor is both, and has one mark.
    const plant = overview.devices.find((each) => each.id === "plant")!;
    plant.battery = 5;
    plant.battery_low = true;
    const picture = readHome(overview);
    const tree = listHome(picture, overview);

    const living = picture.floors[1]!.areas[0]!;
    expect(living.id).toBe("living");
    expect((find(tree, "area:living") as ListArea).counts).toMatchObject({
      unreachable: living.unreachable.length,
      low: living.low.length,
    });
    // And over the whole home, what the side panel names.
    const branches = tree as ListBranch[];
    const total = (kind: "unreachable" | "low" | "off") =>
      branches.reduce((sum, branch) => sum + branch.counts[kind], 0);
    expect(total("unreachable")).toBe(picture.unreachable.length);
    expect(total("low")).toBe(picture.low.length);
    expect(total("off")).toBe(picture.off);
  });
});

describe("what a device says", () => {
  it("stays quiet when it is healthy and alone", () => {
    expect(say(listOf(home()), "quiet1")).toBe("");
  });

  it("says when it is not reachable, low, or switched off", () => {
    const tree = listOf(home());

    expect(say(tree, "plant")).toBe("xray.list.device.unreachable");
    expect(say(tree, "climate")).toBe('xray.list.device.low {"level":12}');
    expect(say(tree, "console")).toBe("xray.list.device.off");
  });

  it("says a low battery without a level when it does not tell", () => {
    const overview = home();
    overview.devices.find((each) => each.id === "climate")!.battery = null;

    expect(say(listOf(overview), "climate")).toBe(
      "xray.list.device.low_no_level",
    );
  });

  it("counts what connects through a hub, and how much of that is in other rooms", () => {
    const overview = home();
    // The premise: two lamps on the Hue Bridge, one in another room.
    const onHue = overview.devices.filter((each) => each.hub === "hue");
    expect(onHue.map((each) => each.id)).toEqual(["ceiling", "lamp"]);

    expect(say(listOf(overview), "hue")).toBe(
      'xray.list.device.hub_elsewhere {"count":2,"elsewhere":1}',
    );
  });

  it("counts a thing once, whichever twin connects, and never the hub itself", () => {
    const overview = home();
    // The premise: both halves of the TV connect through the bridge, and
    // the bridge has a twin of its own that says it does too.
    for (const each of overview.devices) {
      if (each.id === "tv" || each.id === "tv_cast") {
        each.hub = "hue";
      }
    }
    overview.devices.push(
      device("hue_homekit", { kind: "hub", twin_of: "hue", hub: "hue" }),
    );

    expect(deviceIn(listOf(overview), "hue").through).toEqual({
      count: 3,
      elsewhere: 1,
    });
  });

  it("reads twins the way the picture does: off only when all are, a hub when any is", () => {
    const overview = home();
    const tv = overview.devices.find((each) => each.id === "tv")!;
    const cast = overview.devices.find((each) => each.id === "tv_cast")!;
    // The premise: the leader is switched off, its twin still works, and
    // only the twin is a hub.
    tv.state = "disabled";
    cast.kind = "hub";
    overview.devices.find((each) => each.id === "lamp")!.hub = "tv_cast";

    const home_ = readHome(overview);
    const drawn = home_.floors[1]!.areas[0]!.devices.find(
      (each) => each.id === "tv",
    );
    const row = deviceIn(listHome(home_, overview), "tv");
    expect(row.mark).toBe(drawn?.mark);
    expect(row.mark).toBe("hub");
    expect(row.through).toEqual({ count: 1, elsewhere: 0 });
    expect(say(listHome(home_, overview), "lamp")).toBe(
      'xray.list.device.via {"hub":"TV"}',
    );
  });

  it("says a hub with everything in its own room without the other rooms", () => {
    const overview = home();
    overview.devices.find((each) => each.id === "ceiling")!.hub = null;

    expect(say(listOf(overview), "hue")).toBe(
      'xray.list.device.hub {"count":1}',
    );
  });

  it("says what a device connects through, and where that is when it is elsewhere", () => {
    const tree = listOf(home());

    expect(say(tree, "lamp")).toBe('xray.list.device.via {"hub":"Hue Bridge"}');
    expect(say(tree, "ceiling")).toBe(
      'xray.list.device.via_elsewhere {"hub":"Hue Bridge","area":"Living room"}',
    );
    // A hub in no room is no other room to name.
    expect(say(tree, "button")).toBe(
      'xray.list.device.low {"level":8} xray.list.device.via {"hub":"Zigbee coordinator"}',
    );
  });

  it("explains a room that came from a twin", () => {
    const overview = home();
    // The premise: Home Assistant has the remote in no room of its own.
    expect(
      overview.devices.find((each) => each.id === "tv_remote")?.area_inherited,
    ).toBe(true);
    const tree = listOf(overview);

    expect(say(tree, "tv_remote")).toBe("xray.list.device.room_from_twin");
    expect(say(tree, "tv")).toContain(
      'xray.list.device.twin_without_room {"integration":"Google Cast"}',
    );
  });

  it("explains a room that came from the device it is a part of", () => {
    const overview = home();
    const part = overview.devices.find((each) => each.id === "tv_remote");
    // The premise: Home Assistant has it in no room of its own, and the room
    // it is drawn in is the room of the device it is a part of.
    expect(part).toBeDefined();
    part!.area_inherited = false;
    part!.area_from_whole = true;
    part!.part_of = "tv";
    const tree = listOf(overview);

    expect(deviceIn(tree, "tv_remote").roomFromWhole).toBe(true);
    expect(say(tree, "tv_remote")).toBe("xray.list.device.room_from_whole");
  });
});

describe("a long room", () => {
  it("shows what has something to say first, and folds the quiet rest by name", () => {
    const overview = home();
    // The premise: the kids' room is long, and two of its devices speak.
    expect(overview.areas[0]!.devices.length).toBeGreaterThan(LONG_ROOM);

    const kids = find(listOf(overview), "area:kids") as ListArea;
    expect(kids.children.map((child) => child.key)).toEqual([
      "device:button",
      "device:ceiling",
      "more:area:kids",
    ]);
    const more = kids.children[2] as ListMore;
    expect(more.devices.map((each) => each.name)).toEqual(
      QUIET.map((id) => `Quiet ${id.slice(5)}`),
    );
    expect(sentenceOf(more, t, list)).toBe("");
  });

  it("folds nothing in a room of the long length or less", () => {
    const overview = home();
    overview.areas[0]!.devices = overview.areas[0]!.devices.slice(0, LONG_ROOM);

    const kids = find(listOf(overview), "area:kids") as ListArea;
    expect(kids.children).toHaveLength(LONG_ROOM);
    expect(kids.children.every((child) => child.kind === "device")).toBe(true);
    // In their own order, by name, the quiet ones too.
    expect(kids.children[0]?.key).toBe("device:button");
  });

  it("folds nothing when every device has something to say", () => {
    const overview = home();
    for (const each of overview.devices) {
      if (QUIET.includes(each.id)) {
        each.state = "disabled";
      }
    }

    const kids = find(listOf(overview), "area:kids") as ListArea;
    expect(kids.children.some((child) => child.kind === "more")).toBe(false);
  });
});

describe("the keyboard", () => {
  const tree = listOf(home());
  // The floors open, everything else closed: the default of the page.
  const rowsWith = (open: string[] = [], unfolded: string[] = []) =>
    visibleRows(
      tree,
      (node) =>
        node.kind === "floor" ||
        node.kind === "loose" ||
        open.includes(node.key),
      new Set(unfolded),
    );
  const go = (rows: ReturnType<typeof rowsWith>, from: string, key: string) =>
    walk(rows, from, key, (node) => ("name" in node ? node.name : node.key));

  it("shows a branch's rows only while it is open, with where each sits", () => {
    const rows = rowsWith(["area:office"]);

    expect(rows.map((row) => [row.node.key, row.level])).toEqual([
      ["floor:up", 1],
      ["area:kids", 2],
      ["area:office", 2],
      ["device:console", 3],
      ["floor:down", 1],
      ["area:living", 2],
      ["loose", 1],
      ["area:garden", 2],
      ["no_room", 1],
    ]);
    expect(rows[2]).toMatchObject({
      setSize: 2,
      position: 2,
      parent: "floor:up",
      expanded: true,
    });
    expect(rows[3]?.expanded).toBeUndefined();
  });

  it("unfolds the quiet devices of a long room in place", () => {
    const rows = rowsWith(["area:kids"], ["more:area:kids"]);
    const kids = rows.filter((row) => row.parent === "area:kids");

    expect(kids).toHaveLength(11);
    expect(kids[2]?.node.key).toBe("device:quiet1");
    expect(kids[2]).toMatchObject({ position: 3, setSize: 11 });
  });

  it("goes down and up a row, and stops at the ends", () => {
    const rows = rowsWith();

    expect(go(rows, "floor:up", "ArrowDown")).toEqual({ focus: "area:kids" });
    expect(go(rows, "area:kids", "ArrowUp")).toEqual({ focus: "floor:up" });
    expect(go(rows, "floor:up", "ArrowUp")).toBeUndefined();
    expect(go(rows, "no_room", "ArrowDown")).toBeUndefined();
  });

  it("opens a branch to the right, then steps into it", () => {
    expect(go(rowsWith(), "area:kids", "ArrowRight")).toEqual({
      open: "area:kids",
    });
    expect(go(rowsWith(["area:kids"]), "area:kids", "ArrowRight")).toEqual({
      focus: "device:button",
    });
    // A device has nothing to open.
    expect(
      go(rowsWith(["area:kids"]), "device:button", "ArrowRight"),
    ).toBeUndefined();
  });

  it("closes a branch to the left, or steps out to its parent", () => {
    const rows = rowsWith(["area:kids"]);

    expect(go(rows, "area:kids", "ArrowLeft")).toEqual({ close: "area:kids" });
    expect(go(rows, "device:button", "ArrowLeft")).toEqual({
      focus: "area:kids",
    });
    expect(go(rowsWith(), "area:office", "ArrowLeft")).toEqual({
      focus: "floor:up",
    });
    // A closed branch at the top has nowhere to go.
    expect(go(rowsWith(), "no_room", "ArrowLeft")).toBeUndefined();
  });

  it("goes to the first and the last row", () => {
    const rows = rowsWith(["no_room"]);

    expect(go(rows, "area:living", "Home")).toEqual({ focus: "floor:up" });
    expect(go(rows, "floor:up", "End")).toEqual({ focus: "device:zc" });
  });

  it("activates with Enter, and opens every branch beside it with a star", () => {
    const rows = rowsWith();

    expect(go(rows, "area:kids", "Enter")).toEqual({ activate: "area:kids" });
    expect(go(rows, "area:kids", "*")).toEqual({
      openAll: ["area:kids", "area:office"],
    });
  });

  it("goes to the next row starting with a letter, round to the top", () => {
    const rows = rowsWith();

    expect(go(rows, "floor:up", "o")).toEqual({ focus: "area:office" });
    expect(go(rows, "area:office", "K")).toEqual({ focus: "area:kids" });
    expect(go(rows, "floor:up", "x")).toBeUndefined();
  });
});

describe("only what a count led to", () => {
  const keysOf = (nodes: readonly ListNode[]): string[] =>
    nodes.flatMap((node) => [
      node.key,
      ...("children" in node ? keysOf(node.children) : []),
    ]);

  it("keeps the floors and rooms of the switched off devices, and only those", () => {
    const tree = onlyMarked(listOf(home()), "off");

    expect(keysOf(tree)).toEqual(["floor:up", "area:office", "device:console"]);
    const up = tree[0] as ListFloor;
    // What it says is what shows, not what the whole floor has.
    expect(up.areas).toBe(1);
    expect(up.counts).toEqual({ devices: 1, unreachable: 0, low: 0, off: 1 });
  });

  it("finds them in a long room and in no room yet too", () => {
    const overview = home();
    for (const id of ["quiet3", "stray"]) {
      overview.devices.find((each) => each.id === id)!.state = "disabled";
    }

    expect(keysOf(onlyMarked(listOf(overview), "off"))).toEqual([
      "floor:up",
      "area:kids",
      "device:quiet3",
      "area:office",
      "device:console",
      "no_room",
      "device:stray",
    ]);
  });

  it("is empty when nothing is switched off", () => {
    const overview = home();
    overview.devices.find((each) => each.id === "console")!.state = "ok";

    expect(onlyMarked(listOf(overview), "off")).toEqual([]);
  });
});

describe("on the page", () => {
  const mountList = async (path = "/xray?view=list") => {
    const ha = homeAssistant();
    ha.state.xray = home();
    const mounted = await mountPanel(ha.hass, path);
    return { ...ha, ...mounted };
  };
  const item = (
    wrapper: Awaited<ReturnType<typeof mountList>>["wrapper"],
    key: string,
  ) => wrapper.find(`[role=treeitem][data-key="${key}"]`);
  const press = async (
    wrapper: Awaited<ReturnType<typeof mountList>>["wrapper"],
    key: string,
  ) => {
    const focused = document.activeElement as HTMLElement;
    focused.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
    await flushPromises();
    return wrapper;
  };

  it("shows the list when the address asks for it, not the picture", async () => {
    const { wrapper } = await mountList();

    expect(wrapper.find("[role=tree]").exists()).toBe(true);
    expect(wrapper.find("[data-xray-world]").exists()).toBe(false);
    expect(
      wrapper.find('[data-xray-view="list"]').attributes("aria-current"),
    ).toBe("page");
    expect(wrapper.find("[data-xray-services]").text()).toContain(
      'xray.side.services_text {"count":1}',
    );
  });

  it("tags an outside floor and area, and only those", async () => {
    const ha = homeAssistant();
    ha.state.xray = outsideHome();
    const { wrapper } = await mountPanel(ha.hass, "/xray?view=list");

    const tagged = (key: string) =>
      item(wrapper, key).find(":scope > .xray-row [data-xray-list-outside]");
    expect(tagged("floor:down").text()).toContain("xray.outside.title");
    expect(tagged("area:living").exists()).toBe(true);
    expect(tagged("floor:up").exists()).toBe(false);
    expect(tagged("area:office").exists()).toBe(false);
    // The tag is for the eye: the row's name says it too.
    expect(item(wrapper, "area:living").attributes("aria-label")).toContain(
      "xray.outside.title",
    );
  });

  it("gives the lens bar a row of its own, above the intro", async () => {
    const { wrapper } = await mountList();

    // Beside the bar, the intro got what the bar left of the list: a word
    // or two a line. On top, the bar sits where the other lists have it.
    const intro = wrapper
      .findAll("p")
      .find((paragraph) => paragraph.text().includes("xray.list.intro"));
    // The bar's own switch between the picture and the list.
    const bar = wrapper.find('[data-xray-view="list"]');
    expect(intro?.exists()).toBe(true);
    expect(bar.exists()).toBe(true);

    const introRow = intro!.element.parentElement!;
    expect(introRow.contains(bar.element)).toBe(false);
    expect(
      bar.element.compareDocumentPosition(intro!.element) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("switches by the address, so back goes back, and remembers the choice", async () => {
    const { wrapper, router } = await mountList("/xray");
    expect(wrapper.find("[data-xray-world]").exists()).toBe(true);

    await wrapper.find('[data-xray-view="list"]').trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe("/xray?view=list");
    expect(wrapper.find("[role=tree]").exists()).toBe(true);
    expect(window.localStorage.getItem(VIEW_KEY)).toBe("list");

    router.back();
    await flushPromises();
    expect(wrapper.find("[data-xray-world]").exists()).toBe(true);
  });

  it("opens the list on a phone, unless this browser chose the picture", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query) => ({ matches: query.includes("max-width") }) as MediaQueryList,
    );
    const phone = await mountList("/xray");
    expect(phone.wrapper.find("[role=tree]").exists()).toBe(true);
    phone.wrapper.unmount();

    window.localStorage.setItem(VIEW_KEY, "picture");
    const chosen = await mountList("/xray");
    expect(chosen.wrapper.find("[data-xray-world]").exists()).toBe(true);
  });

  it("works when the browser keeps nothing", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("No storage here");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("No storage here");
    });
    const { wrapper } = await mountList("/xray");

    await wrapper.find('[data-xray-view="list"]').trigger("click");
    await flushPromises();
    expect(wrapper.find("[role=tree]").exists()).toBe(true);
  });

  it("shows only the switched off devices, in their rooms, from the address", async () => {
    const { wrapper, router } = await mountList("/xray?view=list&mark=off");

    const marked = wrapper.find("[data-xray-list-marked]");
    expect(marked.text()).toContain('xray.list.marked.off {"count":1}');
    expect(item(wrapper, "floor:down").exists()).toBe(false);
    // Open from the start: the few devices left are the point.
    expect(item(wrapper, "area:office").attributes("aria-expanded")).toBe(
      "true",
    );
    expect(item(wrapper, "device:console").exists()).toBe(true);

    await wrapper.find("[data-xray-list-everything]").trigger("click");
    await flushPromises();

    expect(router.currentRoute.value.fullPath).toBe("/xray?view=list");
    expect(wrapper.find("[data-xray-list-marked]").exists()).toBe(false);
    expect(item(wrapper, "floor:down").exists()).toBe(true);
    // The button went: focus is on the tree, on the row that takes Tab.
    expect(document.activeElement?.getAttribute("role")).toBe("treeitem");
    expect(document.activeElement?.getAttribute("tabindex")).toBe("0");

    router.back();
    await flushPromises();
    expect(wrapper.find("[data-xray-list-marked]").exists()).toBe(true);
  });

  it("reads a mark it does not know as none, and takes it out of the address", async () => {
    const { wrapper, router } = await mountList("/xray?view=list&mark=low");
    await flushPromises();

    expect(router.currentRoute.value.fullPath).toBe("/xray?view=list");
    expect(wrapper.find("[data-xray-list-marked]").exists()).toBe(false);
    expect(item(wrapper, "floor:down").exists()).toBe(true);
  });

  it("shows everything again once the last switched off device is on", async () => {
    const { wrapper, router, state, tickXray } = await mountList(
      "/xray?view=list&mark=off",
    );
    expect(item(wrapper, "floor:down").exists()).toBe(false);
    (
      wrapper.find("[data-xray-list-everything]").element as HTMLElement
    ).focus();

    state.xray.devices.find((each) => each.id === "console")!.state = "ok";
    tickXray();
    await flushPromises();

    expect(wrapper.find("[data-xray-list-marked]").exists()).toBe(false);
    expect(item(wrapper, "floor:down").exists()).toBe(true);
    expect(router.currentRoute.value.fullPath).toBe("/xray?view=list");
    // Show everything went with the filter: its focus is on the tree.
    expect(document.activeElement?.getAttribute("role")).toBe("treeitem");
    expect(document.activeElement?.getAttribute("tabindex")).toBe("0");
  });

  it("moves the focus to the tree when a focused marked device turns on", async () => {
    const ha = homeAssistant();
    ha.state.xray = home();
    ha.state.xray.devices.find((each) => each.id === "lamp")!.state =
      "disabled";
    const { wrapper } = await mountPanel(ha.hass, "/xray?view=list&mark=off");
    (item(wrapper, "device:console").element as HTMLElement).focus();

    // The console is on again; the lamp is still off, the list still marked.
    ha.state.xray.devices.find((each) => each.id === "console")!.state = "ok";
    ha.tickXray();
    await flushPromises();

    expect(wrapper.find("[data-xray-list-marked]").exists()).toBe(true);
    expect(item(wrapper, "device:console").exists()).toBe(false);
    expect(document.activeElement?.getAttribute("role")).toBe("treeitem");
    expect(document.activeElement?.getAttribute("tabindex")).toBe("0");
  });

  it("leaves a focus outside the list where it is when the mark ends by itself", async () => {
    const { wrapper, state, tickXray } = await mountList(
      "/xray?view=list&mark=off",
    );
    (document.activeElement as HTMLElement | null)?.blur();

    state.xray.devices.find((each) => each.id === "console")!.state = "ok";
    tickXray();
    await flushPromises();

    expect(wrapper.find("[data-xray-list-marked]").exists()).toBe(false);
    expect(document.activeElement).toBe(document.body);
  });

  it("leaves the remembered view alone when a count opens the list", async () => {
    window.localStorage.setItem(VIEW_KEY, "picture");
    const { wrapper, router } = await mountList("/xray");
    expect(wrapper.find("[data-xray-world]").exists()).toBe(true);

    await wrapper.find('[data-xray-look="off"] a').trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe("/xray?view=list&mark=off");
    expect(item(wrapper, "device:console").exists()).toBe(true);
    expect(window.localStorage.getItem(VIEW_KEY)).toBe("picture");

    // The next visit without a view in the address: the remembered one.
    await router.push("/xray");
    await flushPromises();
    expect(wrapper.find("[data-xray-world]").exists()).toBe(true);
  });

  it("shows the marked list in a home without rooms, not the setup", async () => {
    const ha = homeAssistant();
    ha.state.xray = xrayOverview({
      floors: [],
      areas: [],
      devices: [
        device("stray", { name: "Stray plug", state: "disabled" }),
        device("lamp", { name: "Floor lamp" }),
      ],
      no_room: ["stray", "lamp"],
      services: [],
      counts: {
        floors: 0,
        areas: 0,
        devices: 2,
        things: 2,
        entities: 2,
        hubs: 0,
        no_room: 2,
        services: 0,
        unavailable: 0,
        disabled: 1,
      },
    });
    const { wrapper, router } = await mountPanel(
      ha.hass,
      "/xray?view=list&mark=off",
    );

    expect(wrapper.find("[data-xray-empty]").exists()).toBe(false);
    expect(router.currentRoute.value.fullPath).toBe("/xray?view=list&mark=off");
    expect(item(wrapper, "device:stray").exists()).toBe(true);
    expect(item(wrapper, "device:lamp").exists()).toBe(false);

    // Without the mark, the home asks for its first room again, and its
    // title holds the focus the list took along.
    const everything = wrapper.find("[data-xray-list-everything]");
    (everything.element as HTMLElement).focus();
    await everything.trigger("click");
    await flushPromises();
    expect(wrapper.find("[data-xray-empty]").exists()).toBe(true);
    expect(document.activeElement).toBe(
      wrapper.find("[data-xray-empty-title]").element,
    );
  });

  it("leaves the focus alone when a home without rooms loses its marked list by itself", async () => {
    const ha = homeAssistant();
    ha.state.xray = xrayOverview({
      floors: [],
      areas: [],
      devices: [device("stray", { name: "Stray plug", state: "disabled" })],
      no_room: ["stray"],
      services: [],
      counts: {
        floors: 0,
        areas: 0,
        devices: 1,
        things: 1,
        entities: 1,
        hubs: 0,
        no_room: 1,
        services: 0,
        unavailable: 0,
        disabled: 1,
      },
    });
    const { wrapper } = await mountPanel(ha.hass, "/xray?view=list&mark=off");
    (document.activeElement as HTMLElement | null)?.blur();

    // The plug is on again: no mark, the setup, and the focus where it was.
    ha.state.xray.devices[0]!.state = "ok";
    ha.tickXray();
    await flushPromises();

    expect(wrapper.find("[data-xray-empty]").exists()).toBe(true);
    expect(document.activeElement).toBe(document.body);
  });

  it("gives the setup the focus when the marked list that had it goes by itself", async () => {
    const ha = homeAssistant();
    ha.state.xray = xrayOverview({
      floors: [],
      areas: [],
      devices: [device("stray", { name: "Stray plug", state: "disabled" })],
      no_room: ["stray"],
      services: [],
      counts: {
        floors: 0,
        areas: 0,
        devices: 1,
        things: 1,
        entities: 1,
        hubs: 0,
        no_room: 1,
        services: 0,
        unavailable: 0,
        disabled: 1,
      },
    });
    const { wrapper } = await mountPanel(ha.hass, "/xray?view=list&mark=off");
    (
      wrapper.find("[data-xray-list-everything]").element as HTMLElement
    ).focus();

    ha.state.xray.devices[0]!.state = "ok";
    ha.tickXray();
    await flushPromises();

    expect(wrapper.find("[data-xray-empty]").exists()).toBe(true);
    expect(document.activeElement).toBe(
      wrapper.find("[data-xray-empty-title]").element,
    );
  });

  it("leaves the mark behind for the picture", async () => {
    const { wrapper } = await mountList("/xray?view=list&mark=off");

    expect(wrapper.find('[data-xray-view="picture"]').attributes("href")).toBe(
      "/xray?view=picture",
    );
  });

  it("is a tree with levels, positions, groups, and one row to Tab to", async () => {
    const { wrapper } = await mountList();

    const up = item(wrapper, "floor:up");
    expect(up.attributes()).toMatchObject({
      "aria-level": "1",
      "aria-setsize": "4",
      "aria-posinset": "1",
      "aria-expanded": "true",
      tabindex: "0",
    });
    expect(up.find(":scope > [role=group]").exists()).toBe(true);
    const kids = item(wrapper, "area:kids");
    expect(kids.attributes()).toMatchObject({
      "aria-level": "2",
      "aria-expanded": "false",
      tabindex: "-1",
    });
    // Its name, and what it says, in one label.
    expect(kids.attributes("aria-label")).toMatch(
      /^Kids' room\. .*xray\.list\.branch\.low_one/,
    );
    expect(wrapper.findAll("[role=treeitem][tabindex='0']")).toHaveLength(1);
  });

  it("walks by keyboard, opens a room, and steps into a device's way home", async () => {
    const { wrapper, router } = await mountList();

    (item(wrapper, "floor:up").element as HTMLElement).focus();
    await press(wrapper, "ArrowDown");
    expect(document.activeElement).toBe(item(wrapper, "area:kids").element);
    expect(item(wrapper, "area:kids").attributes("tabindex")).toBe("0");
    expect(item(wrapper, "floor:up").attributes("tabindex")).toBe("-1");

    await press(wrapper, "ArrowRight");
    expect(item(wrapper, "area:kids").attributes("aria-expanded")).toBe("true");
    await press(wrapper, "ArrowRight");
    expect(document.activeElement).toBe(item(wrapper, "device:button").element);
    const label = item(wrapper, "device:button").attributes("aria-label");
    expect(label).toMatch(/^Night light button\. /);
    expect(label).toContain('xray.list.device.low {"level":8}');
    expect(label).toContain(
      'xray.list.device.via {"hub":"Zigbee coordinator"}',
    );

    await press(wrapper, "Enter");
    // Its walk, with the way back to the list. Home Assistant is one
    // select further, from there.
    await vi.waitFor(() =>
      expect(router.currentRoute.value.path).toBe("/xray/device/button"),
    );
    expect(router.currentRoute.value.query.view).toBe("list");
  });

  it("steps into an area with Enter", async () => {
    const { wrapper, router } = await mountList();

    (item(wrapper, "area:office").element as HTMLElement).focus();
    await press(wrapper, "Enter");

    // The area's page loads on its first visit.
    await vi.waitFor(() =>
      expect(router.currentRoute.value.path).toBe("/xray/area/office"),
    );
  });

  it("unfolds a long room in place, and focuses the first that unfolded", async () => {
    const { wrapper } = await mountList();
    await item(wrapper, "area:kids")
      .find("[data-xray-toggle]")
      .trigger("click");
    const more = item(wrapper, "more:area:kids");
    expect(more.attributes("aria-label")).toContain(
      'xray.list.more {"count":9}',
    );

    (more.element as HTMLElement).focus();
    await press(wrapper, "Enter");

    expect(item(wrapper, "more:area:kids").exists()).toBe(false);
    expect(document.activeElement).toBe(item(wrapper, "device:quiet1").element);
  });

  it("keeps open branches and focus when the home changes", async () => {
    const { wrapper, state, tickXray } = await mountList();
    await item(wrapper, "area:living")
      .find("[data-xray-toggle]")
      .trigger("click");
    (item(wrapper, "device:lamp").element as HTMLElement).focus();
    await flushPromises();

    state.xray.areas[0]!.name = "Nursery";
    tickXray();
    await flushPromises();

    expect(wrapper.text()).toContain("Nursery");
    expect(item(wrapper, "area:living").attributes("aria-expanded")).toBe(
      "true",
    );
    expect(document.activeElement).toBe(item(wrapper, "device:lamp").element);
  });

  it("hands focus to the room when the device with it goes", async () => {
    const { wrapper, state, tickXray } = await mountList();
    await item(wrapper, "area:living")
      .find("[data-xray-toggle]")
      .trigger("click");
    (item(wrapper, "device:lamp").element as HTMLElement).focus();
    await flushPromises();

    const living = state.xray.areas.find((area) => area.id === "living")!;
    living.devices = living.devices.filter((id) => id !== "lamp");
    tickXray();
    await flushPromises();

    expect(item(wrapper, "device:lamp").exists()).toBe(false);
    expect(document.activeElement).toBe(item(wrapper, "area:living").element);
  });
});
