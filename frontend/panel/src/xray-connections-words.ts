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
  WAYS,
  type Connections,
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
