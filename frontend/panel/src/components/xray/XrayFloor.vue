<script setup lang="ts">
/**
 * One floor through the Connections lens: its rooms side by side, every
 * device by name, and every way in at once. On each trunk, how many lean
 * on it. Over the rooms, what comes in from the floors above and below;
 * under them, what has no floor.
 *
 * One room the same way: every device in it, and the device at the far
 * end of each line in the card of its own room, with the way into that
 * room. Beside it, what leaves the room and what comes in.
 *
 * The overview and the backend's connections, both followed live. Only this lens has a
 * floor: the others lead back to the whole home. A room keeps the lenses
 * that have a page for one.
 */
import {
  type ComponentPublicInstance,
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useTemplateRef,
  watch,
} from "vue";
import { useRoute } from "vue-router";
import {
  FIT_MARGIN,
  fitCards,
  fitScale,
  fitWidth,
  type Size,
  usePanZoom,
} from "../../composables/pan-zoom";
import { useKeptFocus } from "../../composables/kept-focus";
import { useStrings } from "../../composables/strings";
import { useXrayOverview } from "../../composables/xray";
import { useConnectionLines } from "../../composables/xray-connection-lines";
import { keptQuery } from "../../composables/xray-lens";
import { useXrayConnections } from "../../composables/xray-connections";
import { useXrayView } from "../../composables/xray-view";
import { areaIcon } from "../../area-icons";
import { useHass } from "../../hass";
import { readHome } from "../../xray";
import { deviceIconOf } from "../../xray-area-icons";
import { isWeak, type Protocol } from "../../xray-connections";
import { floorFromAnswer, roomFromAnswer } from "../../xray-connections-answer";
import {
  type Crossing,
  type FloorConnections,
  type FloorEnd,
  type FloorLine,
  waysUnknown,
} from "../../xray-connections-floor";
import { NO_ROOM, type RoomConnections } from "../../xray-connections-room";
import {
  cardsPast,
  wholeAtRest,
  zoomDocks,
  type FloorSizes,
  layoutFloor,
  STRIP_HEIGHT,
} from "../../xray-connections-floor-layout";
import { WAY_ICONS } from "../../xray-connections-icons";
import { lineSentences, protocolName } from "../../xray-connections-words";
import { focusPath } from "../../xray-focus";
import SpookGhost from "../SpookGhost.vue";
import XrayBar from "./XrayBar.vue";
import XrayConnectionLines from "./XrayConnectionLines.vue";
import XrayConnectionsKey from "./XrayConnectionsKey.vue";
import XrayConnectionsList from "./XrayConnectionsList.vue";
import XrayConnectionsSide from "./XrayConnectionsSide.vue";
import XrayCrumb, { type XrayCrumbStep } from "./XrayCrumb.vue";
import XrayPictureFrame from "./XrayPictureFrame.vue";
import XrayProblem from "./XrayProblem.vue";
import XrayRoomWays from "./XrayRoomWays.vue";
import type { SideWords } from "./xray-side-words";
import XrayIcon from "./XrayIcon.vue";

/** One floor, or one room: one of the two. */
const props = defineProps<{ floorId?: string; areaId?: string }>();
const t = useStrings();
const hass = useHass();
const route = useRoute();
const { view, remember } = useXrayView();

const overviewRead = useXrayOverview();
const connectionsRead = useXrayConnections(
  props.areaId === undefined
    ? { kind: "floor", id: props.floorId ?? "" }
    : { kind: "area", id: props.areaId },
);

// Whichever could not be read: trying again asks both.
const problem = computed(
  () => overviewRead.problem.value ?? connectionsRead.problem.value,
);
const retrying = computed(
  () => overviewRead.retrying.value || connectionsRead.retrying.value,
);
const retry = () => {
  if (overviewRead.problem.value) {
    overviewRead.retry();
  }
  if (connectionsRead.problem.value) {
    connectionsRead.retry();
  }
};

// Back where it came from, through the same lens and in the same view.
const wholeHome = computed(() => ({
  path: "/xray",
  query: keptQuery(route.query),
}));

const home = computed(() =>
  overviewRead.overview.value
    ? readHome(overviewRead.overview.value)
    : undefined,
);

const floor = computed((): FloorConnections | RoomConnections | undefined => {
  const overview = overviewRead.overview.value;
  const answer = connectionsRead.connections.value;
  // Null: the backend has no such floor or room any more.
  if (!home.value || !overview || !answer) {
    return undefined;
  }
  return props.areaId === undefined
    ? floorFromAnswer(answer, home.value, overview, props.floorId ?? "")
    : roomFromAnswer(
        answer,
        home.value,
        overview,
        props.areaId,
        t("xray.corner.title"),
      );
});

/** The room, on a room's page. */
const room = computed(() =>
  props.areaId !== undefined && floor.value && "area" in floor.value
    ? floor.value
    : undefined,
);
/** The words of a floor, or of a room. */
const scope = computed(() => (props.areaId === undefined ? "floor" : "room"));

/** The floor a room is on, as a way there. */
const roomFloor = computed(() => {
  const on = room.value?.roomFloor;
  return on
    ? {
        name: on.name,
        to: { path: `/xray/floor/${on.id}`, query: keptQuery(route.query) },
      }
    : undefined;
});

/** Where you are under the whole home: a room's floor, then this page. */
const crumbSteps = computed((): XrayCrumbStep[] => [
  ...(roomFloor.value ? [roomFloor.value] : []),
  { name: floor.value?.floor.name ?? "" },
]);

/** Where a card of the picture leads: its room, or no room yet. */
const roomPath = (id: string) =>
  id === NO_ROOM ? "/xray/no-room" : `/xray/area/${id}`;
/** A card of another room on a room's page: where a line of it ends. */
const isOther = (id: string) =>
  room.value !== undefined && id !== room.value.area.id;

const loading = computed(
  () =>
    !overviewRead.overview.value ||
    connectionsRead.connections.value === undefined,
);

// What the strips and the band say wraps, never cut off: the page measures
// how tall it is drawn and lays the floor out again around it.
const sizes = ref<FloorSizes>({});

const picture = computed(() =>
  floor.value ? layoutFloor(floor.value, sizes.value) : undefined,
);

/** One network on its own, or all of them. */
const only = ref<Protocol>();
watch(floor, (now) => {
  if (
    only.value !== undefined &&
    now !== undefined &&
    !now.connections.protocols.some(
      (summary) => summary.protocol === only.value,
    )
  ) {
    only.value = undefined;
  }
});
const faded = (way: string) =>
  only.value !== undefined && way !== only.value ? true : undefined;

const list = (names: string[]) =>
  new Intl.ListFormat(hass.value.language || "en", {
    type: "conjunction",
  }).format(names);

/**
 * What comes in from elsewhere, in whole sentences. Without a device that
 * comes in, only lines reach there: a way out of this floor, or a line to a
 * hub here from a device there. Which way is not said.
 */
const crossingWords = (crossing: Crossing) =>
  crossing.devices === 0
    ? t("xray.connections.floor.lines_there")
    : [
        t("xray.connections.floor.crossing", { count: crossing.devices }),
        ...crossing.through.map((entry) =>
          t("xray.connections.floor.through", {
            device: entry.name,
            count: entry.count,
          }),
        ),
      ].join(" ");

/** The floors above, over the rooms, and below, under them. */
const strips = computed(() => {
  const read = floor.value;
  const placed = picture.value;
  if (!read || !placed) {
    return [];
  }
  return [
    {
      key: "above",
      box: placed.above,
      crossing: read.above,
      icon: "i-mdi-arrow-up",
    },
    {
      key: "below",
      box: placed.below,
      crossing: read.below,
      icon: "i-mdi-arrow-down",
    },
  ].flatMap(({ box, crossing, ...strip }) =>
    box && crossing ? [{ ...strip, box, crossing }] : [],
  );
});

const looseNames = computed(() => {
  const loose = floor.value?.loose;
  if (!loose) {
    return "";
  }
  return list([
    ...loose.names,
    ...(loose.noRoom ? [t("xray.corner.title")] : []),
  ]);
});

/** One end of a line, by name, as a sentence says it. */
const endName = (end: FloorEnd): string => {
  if (end.kind === "device") {
    // Every drawn card: on a room's page, a line ends in another room too.
    return deviceName(end.id);
  }
  if (end.kind === "node") {
    return end.name;
  }
  if (end.kind === "above") {
    return t("xray.connections.floor.upstairs");
  }
  if (end.kind === "below") {
    return t("xray.connections.floor.downstairs");
  }
  return looseNames.value;
};

/**
 * Who speaks for a line to a hub on another floor: folded into that floor,
 * the hub has no name here. The device here says who told it.
 */
const foldedHub = (line: FloorLine): string | undefined => {
  if (
    !line.throughHub ||
    line.from.kind !== "device" ||
    line.to.kind === "device" ||
    line.to.kind === "node"
  ) {
    return undefined;
  }
  return floor.value?.connections.devices.get(line.from.id)?.says?.by;
};

/**
 * Where the devices folded into a line from elsewhere show their own lines:
 * on their own floor, or, on no floor, on the whole home.
 */
const foldedInto = (line: FloorLine): "floor" | "home" | undefined => {
  if (line.from.kind === "above" || line.from.kind === "below") {
    return "floor";
  }
  return line.from.kind === "loose" ? "home" : undefined;
};

/** A count on a line, for whoever cannot see the line it is on. */
const leanText = (line: FloorLine) =>
  t("xray.connections.floor.lean_link", {
    from: endName(line.from),
    to: endName(line.to),
    count: line.behind.length,
  });

const words = computed((): SideWords | undefined => {
  const read = floor.value;
  if (!read) {
    return undefined;
  }
  const here = room.value;
  // Words a floor and a room both have, each its own.
  const k = (key: string) => `xray.connections.${scope.value}.${key}`;
  const lead = here
    ? t(
        here.roomFloor
          ? "xray.connections.room.lead_on_floor"
          : "xray.connections.room.lead",
        {
          floor: here.roomFloor?.name ?? "",
          devices: here.connections.devices.size,
          networks: here.connections.protocols.length,
        },
      )
    : t("xray.connections.floor.lead", {
        devices: read.connections.devices.size,
        rooms: read.rooms.length,
      });
  // In a room, only where a network reaches Home Assistant in it.
  const homeIn = here
    ? read.homeEnds.some((id) => here.own.has(id))
    : read.homeEnds.length > 0;
  const homeHere = homeIn ? ` ${t("xray.connections.floor.home_here")}` : "";

  const { reachedBy, unknown } = waysUnknown(read);
  // No network here says which way: the ghost says why, once. Where only a
  // bridge speaks, its own sentence below is all there is to say: it tells
  // whether it reaches a device, not how well. Where nobody speaks at all,
  // the ghost still says why. That the networks say how well, only when one
  // here does: a network not loaded, or a bridge's word, says nothing of it.
  const heard = read.connections.protocols.some((summary) => summary.heard);
  let say = read.noTrunks
    ? unknown || reachedBy.size === 0
      ? t(heard ? k("no_trunks") : k("say_unknown"))
      : ""
    : t(
        unknown
          ? k("say_unknown")
          : reachedBy.size > 0
            ? k("say_none_known")
            : k("say_none"),
      );
  const busiest = read.busiest;
  if (busiest && here) {
    // In a room: a device elsewhere is said with its room.
    const count = busiest.behind.length;
    const nameOf = (end: FloorEnd): string => {
      if (end.kind === "node") {
        return end.name;
      }
      if (end.kind !== "device") {
        return "";
      }
      const name = deviceName(end.id);
      return here.own.has(end.id)
        ? name
        : t("xray.connections.room.in_room", {
            device: name,
            room: roomOf(end.id),
          });
    };
    const { from, to } = busiest;
    if (from.kind === "device" && here.own.has(from.id)) {
      say = t("xray.connections.room.say", {
        device: nameOf(from),
        count,
        to: nameOf(to),
      });
    } else if (to.kind === "device") {
      say = t("xray.connections.room.say_in", {
        device: nameOf(to),
        count,
        from: nameOf(from),
      });
    }
  } else if (busiest) {
    const count = busiest.behind.length;
    const { from, to } = busiest;
    const nameOf = (id: string) => read.connections.devices.get(id)?.name ?? "";
    if (from.kind === "device") {
      const device = nameOf(from.id);
      if (to.kind === "device") {
        say = t("xray.connections.floor.say", {
          device,
          count,
          to: nameOf(to.id),
        });
      } else if (to.kind === "node") {
        say = t("xray.connections.floor.say", { device, count, to: to.name });
      } else if (to.kind === "above") {
        say = t("xray.connections.floor.say_up", { device, count });
      } else if (to.kind === "below") {
        say = t("xray.connections.floor.say_down", { device, count });
      } else {
        // The areas on no floor it leads to, by name.
        say = t("xray.connections.floor.say", {
          device,
          count,
          to: looseNames.value,
        });
      }
    } else if (to.kind === "device") {
      // Only a line coming in: the device here it comes in through.
      const device = nameOf(to.id);
      if (from.kind === "above") {
        say = t("xray.connections.floor.say_in_above", { device, count });
      } else if (from.kind === "below") {
        say = t("xray.connections.floor.say_in_below", { device, count });
      } else {
        say = t("xray.connections.floor.say_in", {
          device,
          count,
          from: from.kind === "node" ? from.name : looseNames.value,
        });
      }
    }
  }

  for (const [by, count] of reachedBy) {
    say += ` ${t(k("say_reach_only"), { by, count })}`;
  }

  return {
    title: read.floor.name,
    lead: `${lead}${homeHere}`,
    say: say.trim(),
    waysUnsaid: read.noTrunks,
  };
});

// Once per read, not per label: every count on the picture asks for names.
const drawnNames = computed(
  () =>
    new Map(
      (floor.value?.rooms ?? []).flatMap((each) =>
        each.devices.map((device) => [device.id, device.name] as const),
      ),
    ),
);
/** A drawn device by name: of this room, or at a line's far end. */
const deviceName = (id: string): string => drawnNames.value.get(id) ?? "";
/** The room of a device drawn on a room's page. */
const roomOf = (id: string): string =>
  floor.value?.rooms.find((each) =>
    each.devices.some((device) => device.id === id),
  )?.area.name ?? "";

/** A router names its nodes, like a FRITZ! in the mesh: by name only. */
const ROUTER_WAYS: ReadonlySet<Protocol> = new Set(["wifi", "wired"]);

/** Nodes without a device: what they are, as far as I can tell. */
const nodeText = (protocol: Protocol, isHome: boolean) =>
  t(
    isHome
      ? "xray.connections.floor.node_home"
      : ROUTER_WAYS.has(protocol)
        ? "xray.connections.network.router_node"
        : "xray.connections.floor.node",
    { network: protocolName(protocol, t) },
  );

// The legend is under the box, not on it: the picture only ends with a
// little room, as it starts.
const BOTTOM = FIT_MARGIN;

const box = useTemplateRef<HTMLElement>("box");
const size = computed(() => ({
  width: picture.value?.width ?? 0,
  height: (picture.value?.height ?? 0) + BOTTOM,
}));
// What floats over the picture: where you are, the lenses and the
// networks. As tall as it is drawn: on a narrow screen it stacks.
const bar = useTemplateRef<HTMLElement>("bar");
const barHeight = ref(94);
// The bar's own distance from the top, and some air under it.
const BAR_TOP = 16;
const BAR_GAP = 14;

// The bar shows once the floor is read, not when the page mounts.
watch(bar, (element, _, onCleanup) => {
  if (!element || typeof ResizeObserver === "undefined") {
    return;
  }
  const observer = new ResizeObserver(() => {
    barHeight.value = element.offsetHeight || barHeight.value;
  });
  observer.observe(element);
  onCleanup(() => observer.disconnect());
});

const underTheBar = computed(() => BAR_TOP + barHeight.value + BAR_GAP);

// The smallest text drawn, like a count on a line, at scale 1. At rest it
// never shows smaller than 12 px: the fit stops at that scale.
const SMALLEST_TEXT = 12;
const READABLE = 12 / SMALLEST_TEXT;

// Fills the width, right under the bar, never under `READABLE`: a floor
// wider than that pans. Every line on a floor ends at Home Assistant: a
// floor too wide for the box opens on the end where it is.
const FIT = { smallest: READABLE, largest: 1.15 };
const fitFloor = (placed: Size, space: Size) =>
  wholeAtRest(
    fitWidth({ top: underTheBar.value, ...FIT })(
      placed,
      space,
      picture.value?.home,
    ),
    cards.value,
    space.width,
  );

// A room opens with every card in view: what leaves it is the point. Never
// under `READABLE`: a room wider than that opens on itself and the cards
// nearest it, each whole. It is the first card.
const ROOM_FIT = { smallest: READABLE, largest: 1.15 };
/** The rooms, the nodes and what has no floor: each a whole to show. */
const cards = computed(() => {
  const drawn = picture.value;
  return drawn
    ? [...drawn.rooms, ...drawn.nodes, ...(drawn.loose ? [drawn.loose] : [])]
    : [];
});
const fitRoom = (placed: Size, space: Size) =>
  wholeAtRest(
    fitCards({ top: underTheBar.value, ...ROOM_FIT })(
      placed,
      space,
      cards.value,
    ),
    cards.value,
    space.width,
  );

const {
  view: placing,
  transform,
  gliding,
  zoomIn,
  zoomOut,
  fit,
  panBy,
  canZoomIn,
  canZoomOut,
  moved,
  handlers,
  onClickCapture,
} = usePanZoom(box, size, {
  fit: (placed, space) =>
    room.value ? fitRoom(placed, space) : fitFloor(placed, space),
  top: underTheBar,
});

/** What the zoom under the picture works on. */
const zoomable = computed(() => ({
  zoomIn,
  zoomOut,
  fit,
  canZoomIn: canZoomIn.value,
  canZoomOut: canZoomOut.value,
}));

/** The devices at the ends of a line that are drawn here. */
const endsOf = (line: FloorLine) =>
  [line.from, line.to].map((end) =>
    end.kind === "device" ? end.id : undefined,
  );
/** Where each device is in the order of the picture: the keyboard's walk. */
const devicePlace = computed(
  () =>
    new Map(
      picture.value?.devices.map((placed, index) => [placed.device.id, index]),
    ),
);

/**
 * Pointing at a line, giving it the focus or picking it: the lines, as
 * every view of Connections has them, the whole home's too.
 */
const lines = useConnectionLines<FloorLine>({
  picture: () => picture.value,
  // By its device here: the one it starts at, else the one it comes in to.
  placeOf: (line) => {
    const [from, to] = endsOf(line);
    return devicePlace.value.get(from ?? to ?? "");
  },
  endsOf,
  sentences: (line) =>
    lineSentences(
      line,
      {
        from: endName(line.from),
        to: endName(line.to),
        hub: foldedHub(line),
        folded: foldedInto(line),
      },
      t,
    ),
  pictureElement: () => box.value,
  overTop: () => bar.value,
  panBy: (dx, dy) => panBy(dx, dy),
  view: () => ({ transform: transform.value, gliding: gliding.value }),
  t,
});

const lineStepsBack = (line: FloorLine) =>
  (line.protocol === "hub" ? only.value !== undefined : faded(line.protocol)) ||
  (lines.forward.value !== undefined && !lines.forward.value.has(line.key));

/** Whether a line runs over a network I only know the hub of. */
const hasOther = computed(() =>
  picture.value?.lines.some((placed) => placed.line.protocol === "hub"),
);
/** The network the legend's samples are in: the one picked, or the first. */
const legendWay = computed(
  () =>
    only.value ?? floor.value?.connections.protocols[0]?.protocol ?? "zigbee",
);

// Escape lets go of a picked line first, then closes the legend of a phone.
// Only the picture shows a line or the legend: in the list, a pick kept for
// the way back is nothing to let go of, as on the whole home.
const onKeydown = (event: KeyboardEvent) => {
  if (
    event.key === "Escape" &&
    !event.defaultPrevented &&
    view.value === "picture" &&
    lines.escape()
  ) {
    event.preventDefault();
  }
};
onMounted(() => document.addEventListener("keydown", onKeydown));
onBeforeUnmount(() => document.removeEventListener("keydown", onKeydown));

const deviceLink = (id: string) => ({
  path: focusPath(id),
  query: keptQuery(route.query),
});

const STRIP_MARGIN = 16;
/**
 * How far into the picture the box's left edge is: a strip's words start
 * there, so the floor it names stays in view while the picture pans.
 */
const stripInset = computed(() =>
  Math.max(0, (STRIP_MARGIN - placing.value.x) / placing.value.scale),
);

// The box's width, for how wide a strip's words wrap, and its height, for
// the corner the zoom floats in.
const boxWidth = ref(0);
const boxHeight = ref(0);
watch(box, (element, _, onCleanup) => {
  if (!element || typeof ResizeObserver === "undefined") {
    return;
  }
  const observer = new ResizeObserver(() => {
    const width = element.clientWidth;

    // At another width the legend wraps differently: how tall the frame
    // was with the zoom floating says nothing now. See `zoomDocked`.
    if (width !== boxWidth.value) {
      measureFloating();
    }
    boxWidth.value = width;
    readSizes();
  });
  observer.observe(element);
  onCleanup(() => observer.disconnect());
});

/** The cards not whole in view: the picture says it has more. */
const past = computed(() =>
  cardsPast(cards.value, placing.value, boxWidth.value),
);

// From lg the zoom floats in the bottom right corner of the picture. A
// card at rest that reaches that corner would be under it: then the zoom
// docks in the frame's row, beside More. Under lg it is in that row anyway.
const frame = useTemplateRef<ComponentPublicInstance>("frame");
// How tall the frame is now, and how tall it was with the zoom floating at
// rest. Panned, More can come up in it: that is not the floor's.
const frameHeight = ref(0);
const floatingFrame = ref(0);
// The zoom as it floats, and its distance from the box's right and bottom.
const zoomSize = ref({ width: 0, height: 0 });
const ZOOM_MARGIN = 16;
// The width changed while the picture was panned: measure once back at rest.
let measureAtRest = false;

/**
 * How tall the box and the frame are, read together: what one gives, the
 * other takes. And how tall the frame is with the zoom floating at rest;
 * never while panned.
 */
const readSizes = () => {
  const element = frame.value?.$el as HTMLElement | undefined;
  boxHeight.value = box.value?.clientHeight ?? 0;
  frameHeight.value = element?.offsetHeight ?? 0;

  const zoom = element?.querySelector<HTMLElement>("[data-xray-frame-zoom]");
  if (
    !element ||
    !zoom ||
    moved.value ||
    getComputedStyle(zoom).position !== "absolute"
  ) {
    return;
  }

  floatingFrame.value = frameHeight.value;
  zoomSize.value = { width: zoom.offsetWidth, height: zoom.offsetHeight };
};

/**
 * Lets the zoom float once more and measures the frame right after it is
 * drawn so: a docked zoom is never measured floating. Panned, the zoom
 * stays where it is until the picture is back at rest.
 */
const measureFloating = () => {
  if (moved.value) {
    measureAtRest = true;
    return;
  }

  floatingFrame.value = 0;
  void nextTick(readSizes);
};
watch(moved, (now) => {
  if (!now && measureAtRest) {
    measureAtRest = false;
    measureFloating();
  }
});
// Another floor or room: its legend and More are others.
watch(
  () => [props.floorId, props.areaId],
  () => measureFloating(),
);

watch(
  () => frame.value?.$el as HTMLElement | undefined,
  (element, _, onCleanup) => {
    if (!element || typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(readSizes);
    observer.observe(element);
    onCleanup(() => observer.disconnect());
  },
);

/**
 * Whether the zoom would dock now: judged on the floor or room at rest, in
 * the box as it is with the zoom floating. Never on where a person panned
 * or zoomed it, and never on the box the docked zoom leaves: there its
 * corner is free, and it would float again.
 */
const zoomDocksAtRest = computed(() =>
  zoomSize.value.width === 0
    ? false
    : zoomDocks(
        cards.value,
        (space) =>
          room.value ? fitRoom(size.value, space) : fitFloor(size.value, space),
        { width: boxWidth.value, height: boxHeight.value },
        { height: frameHeight.value, floating: floatingFrame.value },
        { ...zoomSize.value, margin: ZOOM_MARGIN },
      ),
);

/**
 * Whether the zoom docks. Panned, it stays where it was, also when the
 * window is resized meanwhile: the frame is measured again, and the zoom
 * judged again, once the picture is back at rest.
 */
const zoomDocked = ref(false);
watch(
  [zoomDocksAtRest, moved],
  ([docks, panned]) => {
    if (!panned) {
      zoomDocked.value = docks;
    }
  },
  { immediate: true },
);

/** Moves the picture just far enough to show the next card whole. */
const showNext = (side: "left" | "right") => {
  const next = past.value[side][0];
  if (next === undefined) {
    return;
  }
  const { x, scale } = placing.value;
  if (side === "right") {
    const toItsEnd =
      x + (next.x + next.width) * scale - (boxWidth.value - FIT_MARGIN);
    const toItsStart = x + next.x * scale - FIT_MARGIN;
    // A card wider than the box shows its start first, its end next time.
    panBy(-(toItsStart > 0.5 ? Math.min(toItsEnd, toItsStart) : toItsEnd), 0);
    return;
  }
  panBy(FIT_MARGIN - (x + next.x * scale), 0);
};

/**
 * A strip's words wrap to the width in view at the floor's fit, not to
 * where the picture is panned: panning slides them, it never wraps them
 * again. In view is the box less the room the fit keeps on both sides.
 */
const stripText = computed(() => {
  const width = picture.value?.width ?? 0;
  // A strip ends before the gutter of the ways round it.
  const stripWidth = strips.value[0]?.box.width ?? width;
  const inView = boxWidth.value
    ? (boxWidth.value - 2 * FIT_MARGIN) / fitScale(FIT, width, boxWidth.value)
    : width;
  return Math.max(0, Math.min(stripWidth, inView) - 2 * STRIP_MARGIN);
});
// The arrow before a strip's words, and the gap after it.
const STRIP_ICON = 30;
const stripStart = (strip: { width: number }) =>
  STRIP_MARGIN +
  Math.max(
    0,
    Math.min(
      stripInset.value,
      strip.width - 2 * STRIP_MARGIN - stripText.value,
    ),
  );

// Measures what wraps: the strips, and the words in the band under the
// rooms, with the room the band keeps around them.
const BAND_PADDING = 24;
const world = useTemplateRef<HTMLElement>("world");
let measuring: ResizeObserver | undefined;
const tallest = (root: HTMLElement, selector: string) =>
  Math.max(
    0,
    ...[...root.querySelectorAll<HTMLElement>(selector)].map(
      (element) => element.offsetHeight,
    ),
  );
const measure = () => {
  const root = world.value;
  if (!root) {
    return;
  }
  const measured = {
    above: tallest(root, "[data-xray-floor-strip=above]"),
    below: tallest(root, "[data-xray-floor-strip=below]"),
    band: tallest(root, "[data-xray-floor-measure]") + BAND_PADDING,
  };
  const now = sizes.value;
  if (
    measured.above !== now.above ||
    measured.below !== now.below ||
    measured.band !== now.band
  ) {
    sizes.value = measured;
  }
};
watch(
  [world, picture],
  ([root]) => {
    measuring?.disconnect();
    if (!root || typeof ResizeObserver === "undefined") {
      return;
    }
    measuring ??= new ResizeObserver(measure);
    for (const element of root.querySelectorAll<HTMLElement>(
      "[data-xray-floor-strip], [data-xray-floor-measure]",
    )) {
      measuring.observe(element);
    }
  },
  { flush: "post" },
);
onBeforeUnmount(() => measuring?.disconnect());

const place = (placed: {
  x: number;
  y: number;
  width: number;
  height: number;
}) => ({
  left: `${placed.x}px`,
  top: `${placed.y}px`,
  width: `${placed.width}px`,
  height: `${placed.height}px`,
});

// A floor or room that goes, or is left with nothing to draw, while the
// page has the focus: the title of what is left holds it, never lost to
// the page. The overview can be in before the connections are: a room is
// gone from the picture while the picture still stands, and the picture
// holds the focus until the title is there.
const page = useTemplateRef<HTMLElement>("page");
const missingTitle = useTemplateRef<HTMLElement>("missingTitle");
const emptyTitle = useTemplateRef<HTMLElement>("emptyTitle");
useKeptFocus(page, () => missingTitle.value ?? emptyTitle.value ?? box.value);
</script>

<template>
  <div
    ref="page"
    class="xray flex min-h-0 flex-1 flex-col"
    data-xray-page
    data-xray-floor
  >
    <XrayProblem
      v-if="problem"
      :problem="problem"
      :retrying="retrying"
      @retry="retry"
    />

    <div
      v-else-if="loading"
      class="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
      role="status"
      data-xray-loading
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="looking" :size="72" />
      <p class="text-sm text-muted">{{ t("xray.loading") }}</p>
    </div>

    <div
      v-else-if="!floor || !picture || !words"
      class="mx-auto flex max-w-110 flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center"
      data-xray-missing
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="shrug" :size="72" />
      <h2
        ref="missingTitle"
        class="font-display text-lg font-bold text-highlighted"
        tabindex="-1"
      >
        {{ t(`xray.connections.${scope}.missing.title`) }}
      </h2>
      <p class="text-sm text-muted">
        {{ t(`xray.connections.${scope}.missing.text`) }}
      </p>
      <UButton
        :to="wholeHome"
        color="neutral"
        variant="outline"
        icon="i-mdi-arrow-left"
        :label="t('xray.room.back')"
      />
    </div>

    <div
      v-else-if="floor.connections.devices.size === 0"
      class="mx-auto flex max-w-110 flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center"
      data-xray-floor-empty
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="shrug" :size="72" />
      <h2
        ref="emptyTitle"
        class="font-display text-lg font-bold text-highlighted"
        tabindex="-1"
      >
        {{ t(`xray.connections.${scope}.empty.title`) }}
      </h2>
      <p class="text-sm text-muted">
        {{ t(`xray.connections.${scope}.empty.text`) }}
      </p>
      <UButton
        :to="wholeHome"
        color="neutral"
        variant="outline"
        icon="i-mdi-arrow-left"
        :label="t('xray.room.back')"
      />
    </div>

    <div
      v-else-if="view === 'list'"
      class="min-h-0 flex-1 overflow-y-auto"
      data-xray-connections
    >
      <XrayConnectionsList :connections="floor.connections" :words="words">
        <template #bar>
          <XrayCrumb :home="wholeHome" :steps="crumbSteps" />
          <XrayBar
            lens="connections"
            :view="view"
            :away="room ? undefined : '/xray'"
            :floor="!room"
            :room="room !== undefined"
            @choose="remember"
          />
        </template>
        <template #side>
          <XrayRoomWays v-if="room" :room="room" />
        </template>
      </XrayConnectionsList>
    </div>

    <div
      v-else
      class="flex min-h-0 flex-1 flex-col lg:flex-row"
      data-xray-connections
    >
      <div
        class="xray-canvas xray-backdrop relative flex min-h-[85dvh] shrink-0 flex-col lg:min-h-0 lg:min-w-0 lg:flex-1 lg:shrink"
      >
        <div
          ref="box"
          class="xray-canvas xray-see-through relative min-h-90 min-w-0 flex-1 overflow-hidden select-none lg:min-h-0"
          tabindex="0"
          role="group"
          :aria-label="
            t(`xray.connections.${scope}.label`, { floor: floor.floor.name })
          "
          v-on="handlers"
          @click.capture="onClickCapture"
          @click="lines.onPictureClick"
        >
          <div
            ref="world"
            class="xray-world absolute top-0 left-0"
            :class="{ gliding }"
            :style="{
              width: `${size.width}px`,
              height: `${size.height}px`,
              transform,
            }"
            data-xray-world
          >
            <div
              class="absolute"
              :style="{
                width: `${picture.width}px`,
                height: `${picture.height}px`,
              }"
            >
              <!--
                A strip's band, under the lines that cross it. Its words come
                over the lines, below: a line never runs through them.
              -->
              <div
                v-for="strip in strips"
                :key="strip.key"
                class="xray-floor-band absolute"
                :style="place(strip.box)"
                :data-xray-floor-strip-band="strip.key"
                aria-hidden="true"
              />

              <div
                v-for="placedRoom in picture.rooms"
                :key="placedRoom.area.id"
                class="xray-floor-room absolute"
                :style="place(placedRoom)"
                :data-other="isOther(placedRoom.area.id) || undefined"
                aria-hidden="true"
              />

              <!-- From Home Assistant to where its networks reach it here. -->
              <svg
                class="pointer-events-none absolute inset-0 overflow-visible"
                :width="picture.width"
                :height="picture.height"
                aria-hidden="true"
                data-xray-floor-lines
              >
                <path
                  v-for="(d, index) in picture.homeLines"
                  :key="index"
                  class="xray-floor-home-line"
                  :d="d"
                />
              </svg>
              <XrayConnectionLines
                :picture="picture"
                :width="picture.width"
                :height="picture.height"
                :lines="lines"
                :steps-back="lineStepsBack"
                :from-of="(line) => endsOf(line)[0]"
              />

              <!-- Over the lines: the words of the strips, on their band. -->
              <p
                v-for="strip in strips"
                :key="strip.key"
                class="xray-floor-strip absolute flex items-center gap-2.5 py-3 text-[16px]"
                :style="{
                  ...place(strip.box),
                  height: undefined,
                  minHeight: `${STRIP_HEIGHT}px`,
                  paddingInlineStart: `${stripStart(strip.box)}px`,
                }"
                :data-xray-floor-strip="strip.key"
              >
                <UIcon
                  :name="strip.icon"
                  class="mt-0.5 size-5 shrink-0 self-start text-(--xray-dimmed)"
                  aria-hidden="true"
                />
                <span
                  class="break-words text-(--xray-text)"
                  :style="{ width: `${stripText - STRIP_ICON}px` }"
                >
                  <strong class="font-semibold text-(--xray-highlighted)">
                    {{ list(strip.crossing.names) }}
                  </strong>
                  {{ crossingWords(strip.crossing) }}
                </span>
              </p>

              <!--
                Over the lines: the names of the rooms. A long one wraps,
                never cut: the layout makes the room taller for its lines.
              -->
              <RouterLink
                v-for="placedRoom in picture.rooms"
                :key="`name:${placedRoom.area.id}`"
                :to="{
                  path: roomPath(placedRoom.area.id),
                  query: keptQuery(route.query),
                }"
                class="xray-floor-title absolute flex min-h-7 items-start gap-2 py-1 text-[15px] leading-5 font-semibold text-(--xray-highlighted)"
                :style="{
                  left: `${placedRoom.x + 14}px`,
                  top: `${placedRoom.y + 11}px`,
                  width: `${placedRoom.width - 28}px`,
                }"
                :data-xray-floor-room="placedRoom.area.id"
                :data-other="isOther(placedRoom.area.id) || undefined"
              >
                <XrayIcon
                  :name="
                    placedRoom.area.id === NO_ROOM
                      ? 'i-mdi-help-circle-outline'
                      : areaIcon(placedRoom.area.icon)
                  "
                  class="mt-px size-4.5 shrink-0 text-(--xray-muted)"
                />
                <span class="min-w-0 break-words" data-xray-floor-room-name>{{
                  placedRoom.area.name
                }}</span>
                <UIcon
                  v-if="isOther(placedRoom.area.id)"
                  name="i-mdi-arrow-right"
                  class="ms-auto mt-px size-4.5 shrink-0 text-(--xray-muted)"
                />
                <span
                  v-else
                  class="ms-auto shrink-0 font-medium text-(--xray-muted)"
                >
                  {{ placedRoom.count }}
                </span>
              </RouterLink>

              <RouterLink
                v-for="placed in picture.devices"
                :key="placed.device.id"
                :to="deviceLink(placed.device.id)"
                class="xray-floor-device"
                :style="{
                  left: `${placed.x}px`,
                  top: `${placed.y}px`,
                  opacity: faded(placed.device.way) ? 0.3 : undefined,
                }"
                :data-way="placed.device.way"
                :data-xray-floor-device="placed.device.id"
                @pointerenter="lines.pointAtDevice($event, placed.device.id)"
                @pointermove="lines.trackOnLine($event)"
                @pointerleave="lines.pointAtDevice($event, undefined)"
              >
                <span
                  class="xray-floor-icon"
                  :data-end="
                    lines.forwardEnds.value.has(placed.device.id) || undefined
                  "
                  :data-passes-on="placed.device.passesOn || undefined"
                  :data-weak="isWeak(placed.device.strength) || undefined"
                  :data-sleeps="
                    (placed.device.sleeps && !isWeak(placed.device.strength)) ||
                    undefined
                  "
                >
                  <UIcon :name="deviceIconOf(placed.device)" class="size-5.5" />
                  <span class="xray-floor-way" aria-hidden="true">
                    <UIcon
                      :name="WAY_ICONS[placed.device.way]"
                      class="size-3"
                    />
                  </span>
                  <!-- Clients Home Assistant has no device for: a count, never who. -->
                  <span
                    v-if="placed.device.others"
                    class="xray-floor-others"
                    :title="
                      t('xray.connections.network.others', {
                        count: placed.device.others,
                      })
                    "
                    data-xray-others
                  >
                    <UIcon
                      name="i-mdi-devices"
                      class="size-3"
                      aria-hidden="true"
                    />
                    <span aria-hidden="true">{{ placed.device.others }}</span>
                    <span class="sr-only">{{
                      t("xray.connections.network.others_label", {
                        count: placed.device.others,
                      })
                    }}</span>
                  </span>
                </span>
                <span class="xray-floor-name">{{ placed.device.name }}</span>
              </RouterLink>

              <!-- Over the icons: a count is never hidden under one. -->
              <template
                v-for="placed in picture.lines"
                :key="`lean:${placed.line.key}`"
              >
                <span
                  v-if="placed.counted"
                  class="xray-lean"
                  :style="{
                    left: `${placed.middle[0]}px`,
                    top: `${placed.middle[1]}px`,
                    opacity: faded(placed.line.protocol) ? 0.3 : undefined,
                  }"
                  :data-way="placed.line.protocol"
                  :title="
                    t('xray.connections.floor.lean', {
                      count: placed.line.behind.length,
                    })
                  "
                  data-xray-lean
                >
                  <UIcon
                    :name="WAY_ICONS[placed.line.protocol]"
                    class="size-3"
                    aria-hidden="true"
                  />
                  <span aria-hidden="true">{{
                    placed.line.behind.length
                  }}</span>
                  <!-- The picture is hidden from a screen reader: which link. -->
                  <span class="sr-only">{{ leanText(placed.line) }}</span>
                </span>
              </template>

              <span
                v-if="picture.home"
                class="xray-floor-ha"
                :style="{
                  left: `${picture.home.x}px`,
                  top: `${picture.home.y}px`,
                }"
                data-xray-floor-home
              >
                <span class="xray-floor-ha-name">
                  {{ t("xray.connections.floor.home") }}
                </span>
                <UIcon name="i-mdi-home-assistant" class="size-6" />
              </span>

              <section
                v-if="picture.loose && floor.loose"
                class="xray-floor-band absolute flex flex-col justify-center px-4 text-[14.5px]"
                :style="place(picture.loose)"
                data-xray-floor-loose
              >
                <div data-xray-floor-measure>
                  <strong
                    class="flex items-center gap-2 font-semibold text-(--xray-highlighted)"
                  >
                    <UIcon
                      name="i-mdi-arrow-down"
                      class="size-4 text-(--xray-dimmed)"
                      aria-hidden="true"
                    />
                    {{ t("xray.connections.floor.not_on_floor") }}
                  </strong>
                  <span class="block ps-6 break-words text-(--xray-muted)">
                    {{ looseNames }}. {{ crossingWords(floor.loose) }}
                  </span>
                </div>
              </section>

              <section
                v-for="placed in picture.nodes"
                :key="placed.node.key"
                class="xray-floor-band absolute flex items-center gap-3 ps-3 pe-4 text-[14.5px]"
                :style="place(placed)"
                :data-way="placed.node.protocol"
                data-xray-floor-node
              >
                <span class="xray-floor-icon shrink-0" data-passes-on>
                  <UIcon
                    :name="WAY_ICONS[placed.node.protocol]"
                    class="size-5"
                  />
                </span>
                <span class="min-w-0" data-xray-floor-measure>
                  <strong
                    class="block font-semibold break-words text-(--xray-highlighted)"
                  >
                    {{ placed.node.name }}
                  </strong>
                  <span class="block text-(--xray-muted)">
                    {{ nodeText(placed.node.protocol, placed.node.home) }}
                  </span>
                </span>
              </section>
            </div>
          </div>
        </div>

        <!--
          The frame, like the room picture's: the legend, More and the zoom,
          under the picture on a phone, where they would lie on the cards.
          From lg the legend and More stay under the picture, on one row,
          and only the zoom floats in its corner, as the room picture's
          frame does. Over a card at rest it docks at the end of that row
          instead: see `zoomDocked`. Outside the
          canvas, the frame passes the keyboard on to the floor: after Zoom
          in, the arrows still move it, and a drag let go over it ends.
        -->
        <XrayPictureFrame
          ref="frame"
          class="relative flex flex-wrap items-end justify-between gap-2 max-lg:bg-(--xray-canvas) max-lg:px-3 max-lg:pt-2 max-lg:pb-3 lg:mx-4 lg:mb-4 lg:flex-nowrap"
          data-xray-floor-frame
          :data-zoom-docked="zoomDocked || undefined"
          :picture="zoomable"
          :handlers="handlers"
          controls="ms-auto flex items-center gap-2 lg:contents"
          :zoom="
            zoomDocked
              ? undefined
              : 'lg:absolute lg:right-0 lg:bottom-full lg:mb-4 lg:flex-col'
          "
        >
          <UButton
            v-if="past.left.length > 0"
            class="xray-float"
            icon="i-mdi-chevron-left"
            color="neutral"
            variant="ghost"
            data-xray-floor-more-left
            @click="showNext('left')"
          >
            {{ t("xray.room.more_left", { count: past.left.length }) }}
          </UButton>
          <XrayConnectionsKey
            :lines="lines"
            :way="legendWay"
            :has-other="hasOther ?? false"
          >
            <li class="flex items-center gap-2">
              <span class="xray-lean" data-sample aria-hidden="true">13</span>
              <b class="font-semibold text-(--xray-text)">
                {{ t("xray.connections.floor.legend_lean") }}
              </b>
            </li>
            <li
              v-if="room && room.others.size > 0"
              class="flex items-center gap-2"
            >
              <UIcon
                name="i-mdi-arrow-right"
                class="size-4 text-(--xray-dimmed)"
                aria-hidden="true"
              />
              <span>
                <b class="font-semibold text-(--xray-text)">
                  {{ t("xray.connections.room.legend_other") }}
                </b>
                <span class="max-sm:hidden" data-xray-legend-text>{{
                  ` ${t("xray.connections.room.legend_other_text")}`
                }}</span>
              </span>
            </li>
          </XrayConnectionsKey>

          <template #beside>
            <UButton
              v-if="past.right.length > 0"
              class="xray-float lg:shrink-0"
              icon="i-mdi-chevron-right"
              color="neutral"
              variant="ghost"
              data-xray-floor-more-right
              @click="showNext('right')"
            >
              {{ t("xray.room.more_right", { count: past.right.length }) }}
            </UButton>
          </template>
        </XrayPictureFrame>

        <!-- What floats on the picture: it does not move along. -->
        <div
          ref="bar"
          class="pointer-events-none absolute top-4 right-4 left-4 flex flex-col gap-2"
        >
          <XrayBar
            lens="connections"
            :view="view"
            :away="room ? undefined : '/xray'"
            :floor="!room"
            :room="room !== undefined"
            floating
            @choose="remember"
          >
            <template #crumb>
              <XrayCrumb
                class="xray-float pointer-events-auto min-h-11 px-3.5 py-1.5 max-sm:py-0"
                :home="wholeHome"
                :steps="crumbSteps"
              />
            </template>
          </XrayBar>

          <div
            class="xray-float xray-segments pointer-events-auto self-start overflow-x-auto"
            role="group"
            :aria-label="t('xray.connections.only.label')"
            data-xray-only
          >
            <button
              type="button"
              :aria-pressed="only === undefined"
              @click="only = undefined"
            >
              <UIcon name="i-mdi-layers-outline" class="size-4" />
              {{ t("xray.connections.only.all") }}
            </button>
            <button
              v-for="summary in floor.connections.protocols"
              :key="summary.protocol"
              type="button"
              :aria-pressed="only === summary.protocol"
              :data-way="summary.protocol"
              :data-xray-only="summary.protocol"
              @click="
                only = only === summary.protocol ? undefined : summary.protocol
              "
            >
              <UIcon
                :name="WAY_ICONS[summary.protocol]"
                class="size-4 text-(--xray-way)"
              />
              {{ protocolName(summary.protocol, t) }}
              <small>{{ summary.devices }}</small>
            </button>
          </div>
        </div>
      </div>

      <XrayConnectionsSide
        class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
        :connections="floor.connections"
        :lines="floor.lines"
        :words="words"
      >
        <XrayRoomWays v-if="room" :room="room" />
      </XrayConnectionsSide>
    </div>
  </div>
</template>
