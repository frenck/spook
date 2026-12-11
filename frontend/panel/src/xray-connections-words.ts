/**
 * What the Connections lens says, in whole sentences: a network by name,
 * how old a reading is, a weak way in as one line, and a tile as a screen
 * reader hears it. Strength always comes with its age.
 */
import { timeAgo } from "@spook/shared/time";
import type { XrayMeasured } from "@spook/shared/websocket/xray-focus";
import type { Translate } from "./composables/strings";
import type { DrawnArea } from "./xray";
import {
  isWeak,
  WAYS,
  type Connections,
  type HomeLine,
  type Protocol,
  type WeakWay,
} from "./xray-connections";
import { believableAt } from "./xray-route";

/** A network by the name people know it by. */
export const protocolName = (protocol: Protocol, t: Translate): string =>
  t(`xray.connections.protocols.${protocol}`);

/**
 * Under a minute, `timeAgo` says "now". Fine for a moment known exactly,
 * but "at least now" says nothing: that is at least a moment ago, with a
 * sentence of its own.
 */
const underAMinute = (at: string, now: Date): boolean =>
  now.getTime() - Date.parse(at) < 60 * 1000;

/**
 * How old a reading is, as a sentence: since a moment when it is known
 * exactly, at least that old when it is not, and that I do not know when
 * nobody does, or the moment cannot be believed.
 */
export const ageSentence = (
  measured: XrayMeasured | undefined,
  language: string,
  now: Date,
  t: Translate,
): string => {
  const at = measured ? believableAt(measured, now) : null;
  if (!measured || at === null) {
    return t("xray.focus.route.age.unknown");
  }

  if (measured.exact) {
    return t("xray.focus.route.age.exact", {
      when: timeAgo(at, language, now),
    });
  }
  if (underAMinute(at, now)) {
    return t("xray.focus.route.age.at_least_moment");
  }
  return t("xray.focus.route.age.at_least", {
    when: timeAgo(at, language, now),
  });
};

/** The oldest reading of the whole home, for the pill over the picture. */
export const oldestWords = (
  oldest: NonNullable<Connections["oldest"]>,
  language: string,
  now: Date,
  t: Translate,
): string => {
  const network = protocolName(oldest.protocol, t);
  const at = believableAt(oldest.measured, now);
  if (at === null) {
    return t("xray.connections.oldest.unknown", { network });
  }

  if (oldest.measured.exact) {
    return t("xray.connections.oldest.exact", {
      when: timeAgo(at, language, now),
      network,
    });
  }
  if (underAMinute(at, now)) {
    return t("xray.connections.oldest.at_least_moment", { network });
  }
  return t("xray.connections.oldest.at_least", {
    when: timeAgo(at, language, now),
    network,
  });
};

/** A piece of a sentence: a name stands out, the rest is plain. */
export interface Part {
  text: string;
  name: boolean;
}

/**
 * A sentence with the names in it marked, so they can stand out. The names
 * go in as markers, and the sentence is cut at them: whatever order a
 * language puts them in.
 */
export const withNames = (
  t: Translate,
  key: string,
  names: Record<string, string>,
): Part[] => {
  const keys = Object.keys(names);
  const markers = Object.fromEntries(
    keys.map((name, index) => [name, `⟦${index}⟧`]),
  );
  return t(key, markers)
    .split(/(⟦\d+⟧)/)
    .filter((piece) => piece !== "")
    .map((piece) => {
      const found = /^⟦(\d+)⟧$/.exec(piece);
      const name = found ? keys[Number(found[1])] : undefined;
      return name === undefined
        ? { text: piece, name: false }
        : { text: names[name]!, name: true };
    });
};

/** A weak way in, as the one sentence of its row, its names marked. */
export const weakSentence = (way: WeakWay, t: Translate): Part[] => {
  const device = way.device.name;
  if (way.kind === "tried") {
    return way.brokeAt === undefined
      ? withNames(t, "xray.connections.weak_row.tried_unknown", { device })
      : withNames(t, "xray.connections.weak_row.tried_at", {
          device,
          at: way.brokeAt,
        });
  }
  if (way.kind === "signal" && way.protocol === "wifi") {
    // Wi-Fi measures the other way round: how well the device hears its
    // access point.
    return way.strength === "none"
      ? withNames(t, "xray.connections.weak_row.signal_wifi_none", { device })
      : withNames(t, "xray.connections.weak_row.signal_wifi", { device });
  }
  if (way.kind === "signal" && way.status === "one_way") {
    // A bridge that says a word, not how well: the only weak one.
    return withNames(t, "xray.connections.weak_row.status_one_way", {
      device,
      by: way.to ?? "",
    });
  }
  if (way.kind === "signal" && way.box) {
    // A box measures, and does not say who hears whom: the signal is
    // between the two, true either way round.
    return withNames(
      t,
      way.strength === "none"
        ? "xray.connections.weak_row.signal_between_none"
        : "xray.connections.weak_row.signal_between",
      { by: way.to ?? "", device },
    );
  }
  if (way.kind === "signal") {
    return way.strength === "none"
      ? withNames(t, "xray.connections.weak_row.signal_none", { device })
      : withNames(t, "xray.connections.weak_row.signal", { device });
  }
  if (way.via !== undefined) {
    const via = way.via;
    if (way.to !== undefined) {
      return withNames(
        t,
        way.strength === "none"
          ? "xray.connections.weak_row.passes_none"
          : "xray.connections.weak_row.passes",
        { device, via, to: way.to },
      );
    }
    const hardly = way.strength === "none";
    let key: string;
    if (way.toHome) {
      key = hardly
        ? "xray.connections.weak_row.passes_home_none"
        : "xray.connections.weak_row.passes_home";
    } else {
      key = hardly
        ? "xray.connections.weak_row.passes_unnamed_none"
        : "xray.connections.weak_row.passes_unnamed";
    }
    return withNames(t, key, { device, via });
  }
  if (way.to === undefined && way.toHome) {
    return way.strength === "none"
      ? withNames(t, "xray.connections.weak_row.link_home_none", { device })
      : withNames(t, "xray.connections.weak_row.link_home", { device });
  }
  if (way.to === undefined) {
    return withNames(t, "xray.connections.weak_row.link_unnamed", { device });
  }
  return way.strength === "none"
    ? withNames(t, "xray.connections.weak_row.link_none", {
        device,
        to: way.to,
      })
    : withNames(t, "xray.connections.weak_row.link", { device, to: way.to });
};

/** Under the sentence of a weak way: where, over what, and how old. */
export const weakDetail = (
  way: WeakWay,
  language: string,
  now: Date,
  t: Translate,
): string =>
  [
    way.area === undefined
      ? t("xray.connections.weak_row.no_room")
      : t("xray.connections.weak_row.in_area", { area: way.area }),
    t("xray.connections.weak_row.network", {
      network: protocolName(way.protocol, t),
    }),
    ageSentence(way.measured, language, now, t),
  ].join(" ");

/**
 * A tile, as a screen reader hears it: the area, how many devices, then
 * how many talk over each network and how many have a weak way in.
 */
export const tileSentence = (
  area: DrawnArea,
  floor: string | undefined,
  connections: Connections,
  t: Translate,
): string => {
  const said = [
    floor === undefined
      ? t("xray.area.label", { area: area.name, count: area.devices.length })
      : t("xray.area.label_on_floor", {
          area: area.name,
          floor,
          count: area.devices.length,
        }),
  ];
  const devices = area.devices
    .map((device) => connections.devices.get(device.id))
    .filter((device) => device !== undefined);
  for (const way of WAYS) {
    const count = devices.filter((device) => device.way === way).length;
    if (count > 0) {
      said.push(t(`xray.connections.tile.${way}`, { count }));
    }
  }
  const weak = devices.filter(
    (device) => device.strength === "weak" || device.strength === "none",
  ).length;
  if (weak > 0) {
    said.push(t("xray.connections.tile.weak", { count: weak }));
  }
  return said.join(" ");
};

/**
 * A line in words, for the card under the picture and a screen reader: who
 * to whom, over what, how strong, and what its network says of it.
 *
 * The words on a line to a hub follow what the backend means by them:
 * only the hub's own word on all of the way, or `unreachable` for a
 * message that was tried and did not arrive, never a guess. A weak one is
 * weak by the device's own reading: of the hops before the hub, I know
 * nothing.
 */
export const lineSentences = (
  line: Pick<
    HomeLine,
    | "protocol"
    | "strength"
    | "strengthByWord"
    | "probably"
    | "throughHub"
    | "status"
    | "unreachableBy"
    | "statusLast"
  >,
  names: {
    from: string;
    to: string;
    hub?: string;
    /**
     * Several devices folded into one line on a floor: where each one's own
     * line shows. Their own floor, or the whole home for devices on no
     * floor, which have no floor of their own to show it.
     */
    folded?: "floor" | "home";
  },
  t: Translate,
): { title: string; facts: string[] } => {
  // None is a reading at the floor, or a message that was tried and did
  // not get through: then there is no signal to speak of, weak or not. A
  // bridge's word is no strength, so none that is not reached is a try.
  // Folded on a floor, several devices make one line, and it cannot say
  // whose: a try, or a reading at the floor beside a bridge's word. Then
  // neither is said.
  const notReached = line.strength === "none" && line.status === "unreachable";
  const failed = notReached && line.unreachableBy === "tried";
  const unsure = notReached && line.unreachableBy === undefined;
  // Folded into a floor elsewhere, several devices make one line, each with
  // what its hub says of it: never said of a floor as if it were one. A
  // line not reached that cannot say whose is such a line too.
  // Not reached, and nobody can say whose word it is: several devices
  // folded into the line say it differently.
  const unsaid =
    line.status === "unreachable" && line.unreachableBy === undefined;
  const folded = names.folded !== undefined || unsaid;
  // Heard one way only is a bridge's word, a Hue Bridge's, never a reading:
  // it counts as weak for it, and says nothing of how strong. Its own
  // sentence says what it is. Who rates it says so, not the status: folded,
  // the worst status may be another device's.
  const weakByWord = line.strengthByWord && isWeak(line.strength);

  // Over what, then how strong, each a sentence of its own: a word like
  // Weak is a label elsewhere, and reads wrong in the middle of one. A
  // cable has no strength, and a line to a hub nothing rates has none
  // either: that is no reading.
  const facts =
    line.protocol === "wired"
      ? [t("xray.connections.line.by_cable")]
      : [
          line.protocol === "hub"
            ? t("xray.connections.line.over_other")
            : t("xray.connections.line.over", {
                network: protocolName(line.protocol, t),
              }),
          ...(weakByWord
            ? []
            : [
                t(
                  `xray.connections.line.strength.${
                    failed
                      ? "failed"
                      : unsure
                        ? "unsure"
                        : (line.strength ?? "unknown")
                  }`,
                ),
              ]),
        ];
  if (line.probably) {
    facts.push(t("xray.connections.line.probably"));
  }
  if (line.throughHub) {
    // A folded line is as weak as the weakest of its devices: no one
    // device's own link.
    facts.push(
      isWeak(line.strength) && !failed && !unsure && !weakByWord
        ? t(
            folded
              ? "xray.connections.line.hub_weak_folded"
              : "xray.connections.line.hub_weak",
          )
        : t("xray.connections.line.hub"),
    );
  }
  // Who says it: the hub at the end, or the one named when that end is a
  // floor elsewhere, which says nothing.
  const hub = names.hub ?? names.to;
  const said = { hub, device: names.from };
  if (line.status !== undefined && folded) {
    // Only a hub says it reaches a device, has trouble, or hears it one
    // way. Not reached is a hub's word or a message that was tried: folded,
    // the backend says which when every device not reached says it the
    // same way, and nobody is credited when they differ. The worst word of
    // its devices wins the fold, so a word other than reached is about at
    // least one of them, never all, and reached is that no one has a
    // worse one.
    facts.push(
      unsaid
        ? t("xray.connections.line.folded_unsaid")
        : line.status === "unreachable" && line.unreachableBy === "tried"
          ? t("xray.connections.line.folded_tried")
          : t(`xray.connections.line.folded_${line.status}`, { hub }),
    );
    // Where each device's own word shows, when that is known.
    if (names.folded !== undefined) {
      facts.push(t(`xray.connections.line.folded_${names.folded}`));
    }
  } else if (line.status === "unreachable") {
    // The bridge's own word, or a message that was tried.
    facts.push(
      t(
        `xray.connections.line.${
          line.unreachableBy === "bridge" ? "unreachable" : "tried"
        }`,
        said,
      ),
    );
  } else if (line.status !== undefined) {
    facts.push(t(`xray.connections.line.${line.status}`, said));
  }
  // Not of now: the last word heard, and since when nobody knows. Never
  // after saying nobody here can tell who says it.
  if (line.statusLast && !unsaid) {
    facts.push(t("xray.focus.route.reach_last", { by: hub }));
  }
  return {
    title: t("xray.connections.line.title", {
      from: names.from,
      to: names.to,
    }),
    facts,
  };
};
