/**
 * X-ray's list: the same home as the picture, as a tree in words. Floors,
 * their areas, the devices in them. For a screen reader, a phone, or anyone
 * who would rather read than look.
 *
 * Read from the same `Home` the picture draws, with the same marks. Only the
 * floors can go another way: the picture stacks them by level, the list has
 * them as Home Assistant does, see `inListOrder`. What the picture leaves to
 * the eye, the list says: what a device connects through, how many connect
 * through a hub, that two devices are one thing. Only what the overview
 * returns.
 *
 * Three steps, each a plain function of what it gets:
 *
 * - `listHome` builds the tree.
 * - `visibleRows` lays out what shows, given which branches are open: the
 *   rows a keyboard walks.
 * - `walk` says where a key goes from a row.
 */
import type { LocalizeValues } from "@spook/shared/hass";
import type {
  XrayDevice,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import type { DrawnArea, DrawnDevice, Home, Mark } from "./xray";

/**
 * The floors in Home Assistant's own order, the one every list keeps. The
 * picture puts the highest level on top; a list reads the way somebody
 * ordered their floors, like from the ground up.
 */
export const inListOrder = <Floor extends { position: number }>(
  floors: readonly Floor[],
): Floor[] => [...floors].sort((one, other) => one.position - other.position);

/** A room with more devices than this is long: its quiet devices fold away. */
export const LONG_ROOM = 8;

/**
 * The marks the list shows on their own, by `mark` in the address. Only
 * switched off: the other marks have Problems. The name in the address is
 * for good, once shipped.
 */
export type ListMark = Extract<Mark, "off">;

export const isListMark = (value: unknown): value is ListMark =>
  value === "off";

/** A device in the list: one row per physical thing, like in the picture. */
export interface ListDevice {
  kind: "device";
  key: string;
  id: string;
  name: string;
  mark: Mark;
  /** How full its emptiest battery is, when it says. */
  battery: number | null;
  /** For a hub: what connects through it, and how many of those are in another room. */
  through: { count: number; elsewhere: number } | undefined;
  /** What it connects through, and the room that is in, when that is another one. */
  via: { name: string; area: string | null } | undefined;
  /** The integrations that see it, when it is one thing seen twice or more. */
  seenBy: string[];
  /** Home Assistant has it in no room: it is here because its twin is. */
  roomFromTwin: boolean;
  /** Home Assistant has it in no room: it is here because its whole is. */
  roomFromWhole: boolean;
  /** The integration of a twin Home Assistant has in no room, if any. */
  twinWithoutRoom: string | undefined;
}

/** The devices of a branch that fold away in a long room. */
export interface ListMore {
  kind: "more";
  key: string;
  devices: ListDevice[];
}

/** What is under a branch, counted for its badges and its sentence. */
export interface ListCounts {
  devices: number;
  unreachable: number;
  low: number;
  off: number;
}

export interface ListArea {
  kind: "area";
  key: string;
  id: string;
  name: string;
  icon: string | null;
  /** Marked outside, itself or by its floor. */
  outside: boolean;
  counts: ListCounts;
  /** What shows when it opens. In a long room, the devices with something to say. */
  children: (ListDevice | ListMore)[];
}

export interface ListFloor {
  kind: "floor";
  key: string;
  id: string;
  name: string;
  icon: string | null;
  level: number | null;
  /** Marked outside: every area on it is outside too. */
  outside: boolean;
  areas: number;
  counts: ListCounts;
  children: ListArea[];
}

/** The areas on no floor, in a branch of their own. */
export interface ListLoose {
  kind: "loose";
  key: string;
  areas: number;
  counts: ListCounts;
  children: ListArea[];
}

/** The devices in no room yet, in a branch of their own. */
export interface ListNoRoom {
  kind: "no_room";
  key: string;
  counts: ListCounts;
  children: (ListDevice | ListMore)[];
}

export type ListBranch = ListFloor | ListLoose | ListArea | ListNoRoom;
export type ListNode = ListBranch | ListDevice | ListMore;

export const isBranch = (node: ListNode): node is ListBranch =>
  node.kind !== "device" && node.kind !== "more";

/** Whether a device has anything to say. A healthy device that stands alone does not. */
export const saysSomething = (device: ListDevice): boolean =>
  device.mark !== "device" ||
  device.through !== undefined ||
  device.via !== undefined ||
  device.seenBy.length > 0 ||
  device.roomFromTwin ||
  device.roomFromWhole ||
  device.twinWithoutRoom !== undefined;

const countsOf = (
  devices: readonly Pick<DrawnDevice, "mark">[],
): ListCounts => ({
  devices: devices.length,
  unreachable: devices.filter((device) => device.mark === "unreachable").length,
  low: devices.filter((device) => device.mark === "low").length,
  off: devices.filter((device) => device.mark === "off").length,
});

const sum = (counts: readonly ListCounts[]): ListCounts => ({
  devices: counts.reduce((total, each) => total + each.devices, 0),
  unreachable: counts.reduce((total, each) => total + each.unreachable, 0),
  low: counts.reduce((total, each) => total + each.low, 0),
  off: counts.reduce((total, each) => total + each.off, 0),
});

/**
 * The devices of a room, in the order they show. A short room shows all of
 * them by name. A long one shows the devices with something to say first,
 * and folds the quiet rest, by name, behind one row.
 */
const inOrder = (
  devices: ListDevice[],
  branchKey: string,
): (ListDevice | ListMore)[] => {
  if (devices.length <= LONG_ROOM) {
    return devices;
  }

  const speaking = devices.filter(saysSomething);
  const quiet = devices.filter((device) => !saysSomething(device));
  if (quiet.length === 0) {
    return speaking;
  }
  return [
    ...speaking,
    { kind: "more", key: `more:${branchKey}`, devices: quiet },
  ];
};

/** The tree of the home: the same as the picture, in the same order. */
export const listHome = (home: Home, overview: XrayOverview): ListBranch[] => {
  const rows = new Map(overview.devices.map((device) => [device.id, device]));
  const leaderOf = (id: string): string => rows.get(id)?.twin_of ?? id;

  const twinsOf = new Map<string, XrayDevice[]>();
  for (const device of overview.devices) {
    if (device.twin_of !== null) {
      twinsOf.set(device.twin_of, [
        ...(twinsOf.get(device.twin_of) ?? []),
        device,
      ]);
    }
  }

  // Where each physical thing is: the room of its leading twin.
  const roomOf = new Map<string, string>();
  for (const area of overview.areas) {
    for (const id of area.devices) {
      if (!roomOf.has(leaderOf(id))) {
        roomOf.set(leaderOf(id), area.id);
      }
    }
  }
  const areaNames = new Map(overview.areas.map((area) => [area.id, area.name]));

  // What connects through each hub, a physical thing once. A thing connects
  // through a hub when any of its twins does, to any of the hub's twins.
  const behind = new Map<string, Set<string>>();
  for (const device of overview.devices) {
    if (device.hub === null || device.kind === "service") {
      continue;
    }
    const hub = leaderOf(device.hub);
    const thing = leaderOf(device.id);
    if (hub === thing) {
      continue;
    }
    behind.set(hub, (behind.get(hub) ?? new Set()).add(thing));
  }

  const nameOf = (device: XrayDevice): string =>
    device.integration_name ?? device.integration ?? device.name;

  const listDevice = (drawn: DrawnDevice, room: string | null): ListDevice => {
    const row = rows.get(drawn.id);
    const twins = twinsOf.get(drawn.id) ?? [];
    const parts = row ? [row, ...twins] : twins;

    // A hub when any of its twins is one, the way the picture reads it.
    const connected = behind.get(drawn.id);
    const through =
      parts.some((part) => part.kind === "hub") || connected
        ? {
            count: connected?.size ?? 0,
            elsewhere: [...(connected ?? [])].filter((thing) => {
              const there = roomOf.get(thing);
              return there !== undefined && there !== room;
            }).length,
          }
        : undefined;

    const hubId = parts.find((part) => part.hub !== null)?.hub;
    const hub = hubId ? rows.get(leaderOf(hubId)) : undefined;
    const hubRoom = hub ? roomOf.get(hub.id) : undefined;
    const via =
      hub && hub.id !== drawn.id
        ? {
            name: hub.name,
            area:
              hubRoom !== undefined && hubRoom !== room
                ? (areaNames.get(hubRoom) ?? null)
                : null,
          }
        : undefined;

    const seenBy = twins.length > 0 ? [...new Set(parts.map(nameOf))] : [];

    return {
      kind: "device",
      key: `device:${drawn.id}`,
      id: drawn.id,
      name: drawn.name,
      mark: drawn.mark,
      battery: drawn.battery,
      through,
      via,
      seenBy,
      roomFromTwin: row?.area_inherited ?? false,
      roomFromWhole: row?.area_from_whole ?? false,
      twinWithoutRoom: twins
        .filter((twin) => twin.area_inherited)
        .map(nameOf)[0],
    };
  };

  const listArea = (area: DrawnArea): ListArea => {
    const key = `area:${area.id}`;
    return {
      kind: "area",
      key,
      id: area.id,
      name: area.name,
      icon: area.icon,
      outside: area.outside,
      // What needs a look, from the lists the picture says it from, so a
      // tile and its row never count apart.
      counts: {
        ...countsOf(area.devices),
        unreachable: area.unreachable.length,
        low: area.low.length,
      },
      children: inOrder(
        area.devices.map((device) => listDevice(device, area.id)),
        key,
      ),
    };
  };

  const floorRows = new Map(overview.floors.map((floor) => [floor.id, floor]));
  const floors = inListOrder(home.floors).map((floor): ListFloor => {
    const areas = floor.areas.map(listArea);
    return {
      kind: "floor",
      key: `floor:${floor.id}`,
      id: floor.id,
      name: floor.name,
      icon: floorRows.get(floor.id)?.icon ?? null,
      level: floorRows.get(floor.id)?.level ?? null,
      outside: floor.outside,
      areas: areas.length,
      counts: sum(areas.map((area) => area.counts)),
      children: areas,
    };
  });

  const branches: ListBranch[] = [...floors];
  const loose = home.loose.map(listArea);

  // Without floors, the areas are the home itself: no branch around them.
  if (floors.length === 0) {
    branches.push(...loose);
  } else if (loose.length > 0) {
    branches.push({
      kind: "loose",
      key: "loose",
      areas: loose.length,
      counts: sum(loose.map((area) => area.counts)),
      children: loose,
    });
  }

  if (home.noRoom.length > 0) {
    branches.push({
      kind: "no_room",
      key: "no_room",
      counts: countsOf(home.noRoom),
      children: inOrder(
        home.noRoom.map((device) => listDevice(device, null)),
        "no_room",
      ),
    });
  }

  return branches;
};

/**
 * Only the devices with this mark, in their rooms: the floors and rooms
 * without one go. What a count of the whole home leads to, like the
 * switched off devices. Their counts are of what shows, so a branch never
 * says more than it holds. Every device left has something to say, so
 * nothing folds away. Empty when no device has the mark.
 */
export const onlyMarked = (
  tree: readonly ListBranch[],
  mark: Mark,
): ListBranch[] => {
  const devicesOf = (children: readonly (ListDevice | ListMore)[]) =>
    children
      .flatMap((child) => (child.kind === "more" ? child.devices : [child]))
      .filter((device) => device.mark === mark);

  const areaOf = (area: ListArea): ListArea[] => {
    const devices = devicesOf(area.children);
    return devices.length > 0
      ? [{ ...area, counts: countsOf(devices), children: devices }]
      : [];
  };

  return tree.flatMap((branch): ListBranch[] => {
    switch (branch.kind) {
      case "floor":
      case "loose": {
        const areas = branch.children.flatMap(areaOf);
        return areas.length > 0
          ? [
              {
                ...branch,
                areas: areas.length,
                counts: sum(areas.map((area) => area.counts)),
                children: areas,
              },
            ]
          : [];
      }
      case "area":
        return areaOf(branch);
      case "no_room": {
        const devices = devicesOf(branch.children);
        return devices.length > 0
          ? [{ ...branch, counts: countsOf(devices), children: devices }]
          : [];
      }
    }
  });
};

// ---------------------------------------------------------------------------
// What shows, and how a keyboard walks it.
// ---------------------------------------------------------------------------

/** A row that shows, with where it sits in the tree. */
export interface Row {
  node: ListNode;
  /** One for the top. */
  level: number;
  /** How many siblings it has, itself included, and which one it is. */
  setSize: number;
  position: number;
  /** The key of the branch it is in, if any. */
  parent: string | undefined;
  /** For a branch: open or not. Undefined for a row without children. */
  expanded: boolean | undefined;
}

/** What is under a branch once it is open: a folded room unfolds in place. */
export const childrenOf = (
  node: ListNode,
  unfolded: ReadonlySet<string>,
): ListNode[] => {
  if (!isBranch(node)) {
    return [];
  }
  return node.children.flatMap((child): ListNode[] =>
    child.kind === "more" && unfolded.has(child.key) ? child.devices : [child],
  );
};

/**
 * Every row that shows, top to bottom: a branch's children only while it is
 * open. The order a screen reader reads, and arrow keys walk.
 */
export const visibleRows = (
  tree: readonly ListNode[],
  isOpen: (node: ListBranch) => boolean,
  unfolded: ReadonlySet<string>,
): Row[] => {
  const rows: Row[] = [];
  const add = (
    nodes: readonly ListNode[],
    level: number,
    parent: string | undefined,
  ) => {
    nodes.forEach((node, index) => {
      const branch = isBranch(node);
      const open = branch && isOpen(node);
      rows.push({
        node,
        level,
        setSize: nodes.length,
        position: index + 1,
        parent,
        expanded: branch ? open : undefined,
      });
      if (open) {
        add(childrenOf(node, unfolded), level + 1, node.key);
      }
    });
  };
  add(tree, 1, undefined);
  return rows;
};

/** What a key does on a row. */
export type Step =
  | { focus: string }
  | { open: string }
  | { close: string }
  | { activate: string }
  | { openAll: string[] }
  | undefined;

/**
 * Where a key goes from the row with this key, by the tree view pattern of
 * the ARIA Authoring Practices: Down and Up to the next and previous row,
 * Right opens a branch or steps into an open one, Left closes it or steps
 * out to the parent, Home and End to the first and last row, Enter
 * activates, a star opens every branch next to it, and a letter goes to the
 * next row that starts with it.
 */
export const walk = (
  rows: readonly Row[],
  from: string,
  key: string,
  nameOf: (node: ListNode) => string,
): Step => {
  const index = rows.findIndex((row) => row.node.key === from);
  const row = rows[index];
  if (!row) {
    return undefined;
  }

  switch (key) {
    case "ArrowDown": {
      const next = rows[index + 1];
      return next ? { focus: next.node.key } : undefined;
    }
    case "ArrowUp": {
      const previous = rows[index - 1];
      return previous ? { focus: previous.node.key } : undefined;
    }
    case "ArrowRight": {
      if (row.expanded === false) {
        return { open: from };
      }
      const first = rows[index + 1];
      return row.expanded && first?.parent === from
        ? { focus: first.node.key }
        : undefined;
    }
    case "ArrowLeft": {
      if (row.expanded) {
        return { close: from };
      }
      return row.parent ? { focus: row.parent } : undefined;
    }
    case "Home":
      return rows[0] ? { focus: rows[0].node.key } : undefined;
    case "End": {
      const last = rows[rows.length - 1];
      return last ? { focus: last.node.key } : undefined;
    }
    case "Enter":
      return { activate: from };
    case "*":
      return {
        openAll: rows
          .filter(
            (each) => each.parent === row.parent && each.expanded === false,
          )
          .map((each) => each.node.key),
      };
    default:
      break;
  }

  // A letter: the next row that starts with it, round to the top.
  if (key.length === 1 && key.trim() !== "") {
    const letter = key.toLocaleLowerCase();
    const after = [...rows.slice(index + 1), ...rows.slice(0, index)];
    const match = after.find((each) =>
      nameOf(each.node).toLocaleLowerCase().startsWith(letter),
    );
    return match ? { focus: match.node.key } : undefined;
  }
  return undefined;
};

// ---------------------------------------------------------------------------
// What a row says.
// ---------------------------------------------------------------------------

/** A string of the panel, in the language of the moment. */
export type Say = (key: string, values?: LocalizeValues) => string;

/** The name a row goes by: its own, or what the branch is. */
export const nameOf = (node: ListNode, t: Say): string => {
  switch (node.kind) {
    case "loose":
      return t("xray.loose.title");
    case "no_room":
      return t("xray.corner.title");
    case "more":
      return t("xray.list.more", { count: node.devices.length });
    default:
      return node.name;
  }
};

/** What needs a look under a branch, worst first, one sentence each. */
const problems = (counts: ListCounts, t: Say): string[] => {
  const said: string[] = [];
  const add = (kind: "unreachable" | "low" | "off") => {
    const count = counts[kind];
    if (count === 1) {
      said.push(t(`xray.list.branch.${kind}_one`));
    } else if (count > 1) {
      said.push(t(`xray.list.branch.${kind}_many`, { count }));
    }
  };
  add("unreachable");
  add("low");
  add("off");
  return said;
};

/**
 * What a screen reader hears on a row: its name and its sentence. A floor
 * shows what needs a look under it as badges only, which a screen reader
 * does not get, so it hears that in words.
 */
export const labelOf = (
  node: ListNode,
  t: Say,
  list: (names: string[]) => string,
): string => {
  const said = [sentenceOf(node, t, list)];
  // The tag the eye sees, said first: where it is, then what is in it.
  if ((node.kind === "floor" || node.kind === "area") && node.outside) {
    said.unshift(`${t("xray.outside.title")}.`);
  }
  if (node.kind === "floor" || node.kind === "loose") {
    said.push(...problems(node.counts, t));
  }
  const sentence = said.filter(Boolean).join(" ");
  const name = nameOf(node, t);
  return sentence ? `${name}. ${sentence}` : name;
};

/**
 * What a row shows after its name. Empty for a healthy device that stands
 * alone. A floor says how big it is, and leaves the rest to its badges.
 */
export const sentenceOf = (
  node: ListNode,
  t: Say,
  list: (names: string[]) => string,
): string => {
  const said: string[] = [];
  switch (node.kind) {
    case "floor":
    case "loose":
      said.push(
        t("xray.list.branch.floor", {
          areas: node.areas,
          devices: node.counts.devices,
        }),
      );
      break;
    case "area":
    case "no_room":
      if (node.counts.devices === 0) {
        said.push(t("xray.list.branch.empty"));
      }
      said.push(...problems(node.counts, t));
      break;
    case "device":
      said.push(...deviceSentences(node, t, list));
      break;
    case "more":
      break;
  }
  return said.join(" ");
};

const deviceSentences = (
  device: ListDevice,
  t: Say,
  list: (names: string[]) => string,
): string[] => {
  const said: string[] = [];
  if (device.mark === "unreachable") {
    said.push(t("xray.list.device.unreachable"));
  } else if (device.mark === "low") {
    said.push(
      device.battery === null
        ? t("xray.list.device.low_no_level")
        : t("xray.list.device.low", { level: device.battery }),
    );
  } else if (device.mark === "off") {
    said.push(t("xray.list.device.off"));
  }

  if (device.through) {
    said.push(
      device.through.elsewhere > 0
        ? t("xray.list.device.hub_elsewhere", {
            count: device.through.count,
            elsewhere: device.through.elsewhere,
          })
        : t("xray.list.device.hub", { count: device.through.count }),
    );
  }
  if (device.via) {
    said.push(
      device.via.area === null
        ? t("xray.list.device.via", { hub: device.via.name })
        : t("xray.list.device.via_elsewhere", {
            hub: device.via.name,
            area: device.via.area,
          }),
    );
  }
  if (device.seenBy.length > 0) {
    said.push(
      t("xray.list.device.twin", { integrations: list(device.seenBy) }),
    );
  }
  if (device.roomFromTwin) {
    said.push(t("xray.list.device.room_from_twin"));
  }
  if (device.roomFromWhole) {
    said.push(t("xray.list.device.room_from_whole"));
  }
  if (device.twinWithoutRoom !== undefined) {
    said.push(
      t("xray.list.device.twin_without_room", {
        integration: device.twinWithoutRoom,
      }),
    );
  }
  return said;
};

/** A floor's icon: its own when the panel carries it, else one by its level. */
export const floorIcon = (
  level: number | null,
  carried: string | undefined,
): string => {
  if (carried) {
    return carried;
  }
  switch (level) {
    case -1:
      return "i-mdi-home-floor-negative-1";
    case 0:
      return "i-mdi-home-floor-0";
    case 1:
      return "i-mdi-home-floor-1";
    case 2:
      return "i-mdi-home-floor-2";
    case 3:
      return "i-mdi-home-floor-3";
    default:
      return "i-mdi-home-outline";
  }
};
