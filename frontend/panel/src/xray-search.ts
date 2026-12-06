/**
 * Search in X-ray: the rooms and devices of the home by name, found in the
 * page, in the home it already read. No command in the backend: the
 * overview has every name, and a home of 400 devices is searched before the
 * next key comes in. Automations and scripts too, by the names Home
 * Assistant already gave the page with their states: no request either, and
 * a few hundred of them are a few hundred short names to compare.
 *
 * It finds what the picture draws: a square per physical thing, so the
 * second half of a twin is found as its leader, and services are not found
 * at all. Every word typed has to be somewhere: in the name, the room or the
 * floor. Upper and lower case and accents do not matter, so "cafe" finds
 * "Café".
 */
import type { DrawnArea, DrawnDevice, Home } from "./xray";
import { focusPath } from "./xray-focus";
import { placePath } from "./xray-place";

/** A piece of a name, and whether it is what was typed. */
export interface NamePart {
  text: string;
  hit: boolean;
}

export interface FoundArea {
  kind: "area";
  id: string;
  name: NamePart[];
  icon: string | null;
  floor: string | null;
  /** How many things are in it. */
  devices: number;
  path: string;
}

export interface FoundDevice {
  kind: "device";
  id: string;
  name: NamePart[];
  device: DrawnDevice;
  /** Its room, null for no room yet. */
  area: string | null;
  floor: string | null;
  path: string;
}

/** An automation or a script, by the name its state has. */
export interface SearchPlace {
  kind: "automation" | "script";
  id: string;
  name: string;
}

export interface FoundPlace {
  kind: "place";
  id: string;
  name: NamePart[];
  place: SearchPlace;
  path: string;
}

export type Found = FoundArea | FoundDevice | FoundPlace;

export interface Findings {
  areas: FoundArea[];
  devices: FoundDevice[];
  places: FoundPlace[];
  /** How many there are, also beyond what is shown. */
  total: { areas: number; devices: number; places: number };
}

/** How many of each are shown. Typing more narrows it down. */
export const SHOWN = { areas: 4, devices: 8, places: 5 };

/**
 * The automations and scripts in the states Home Assistant gave the page,
 * by their name. Only asked for while something is typed.
 */
export const placesOf = (
  states: Record<string, { attributes: Record<string, unknown> }>,
): SearchPlace[] =>
  Object.entries(states).flatMap(([id, state]) => {
    const kind = id.startsWith("automation.")
      ? "automation"
      : id.startsWith("script.")
        ? "script"
        : undefined;
    if (!kind) {
      return [];
    }
    const name = state.attributes.friendly_name;
    return [{ kind, id, name: typeof name === "string" ? name : id }];
  });

/**
 * A text for comparing: lower case, without accents. With, for every
 * character of it, where it came from in the text, so a hit can be marked in
 * the name as it is written.
 */
const fold = (text: string): { folded: string; from: number[] } => {
  let folded = "";
  const from: number[] = [];
  let index = 0;
  for (const character of text) {
    // A Greek sigma at the end of a word is written apart, but is the
    // same letter: "ΦΩΣ" finds "Φως".
    const plain = character
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLocaleLowerCase()
      .replace("ς", "σ");
    for (let step = 0; step < plain.length; step += 1) {
      from.push(index);
    }
    folded += plain;
    index += character.length;
  }
  from.push(index);
  return { folded, from };
};

/** The words typed, folded. Empty when nothing but spaces was typed. */
export const wordsOf = (query: string): string[] =>
  fold(query)
    .folded.split(/\s+/u)
    .filter((word) => word !== "");

/** The name in pieces, with what the words matched marked. */
const markName = (name: string, words: string[]): NamePart[] => {
  const { folded, from } = fold(name);

  // Where each word is first found in the name, as stretches of the name.
  const marked = new Array<boolean>(name.length).fill(false);
  for (const word of words) {
    const at = folded.indexOf(word);
    if (at === -1) {
      continue;
    }
    for (let index = from[at]!; index < from[at + word.length]!; index += 1) {
      marked[index] = true;
    }
  }

  const parts: NamePart[] = [];
  for (let index = 0; index < name.length; index += 1) {
    const last = parts[parts.length - 1];
    if (last && last.hit === marked[index]) {
      last.text += name[index];
    } else {
      parts.push({ text: name[index]!, hit: marked[index]! });
    }
  }
  return parts;
};

/**
 * How well a name fits, lower is better: the name starts with what was
 * typed, a word in it does, it has it somewhere, or only its room or floor
 * do.
 */
const fitOf = (name: string, words: string[]): number => {
  const folded = fold(name).folded;
  const typed = words.join(" ");
  if (folded.startsWith(typed)) {
    return 0;
  }
  if (folded.split(/\s+/u).some((word) => word.startsWith(words[0]!))) {
    return 1;
  }
  return words.some((word) => folded.includes(word)) ? 2 : 3;
};

/** Every word is in one of the texts. */
const fits = (words: string[], texts: (string | null)[]): boolean => {
  const folded = texts
    .filter((text) => text !== null)
    .map((text) => fold(text).folded)
    .join("\n");
  return words.every((word) => folded.includes(word));
};

const byFit = <T extends { fit: number; plain: string }>(a: T, b: T) =>
  a.fit - b.fit || a.plain.localeCompare(b.plain);

/**
 * The rooms, devices, automations and scripts that fit what was typed,
 * best first. `places` is only asked for when something was typed.
 */
export const searchHome = (
  home: Home,
  query: string,
  places: () => SearchPlace[] = () => [],
): Findings => {
  const words = wordsOf(query);
  if (words.length === 0) {
    return {
      areas: [],
      devices: [],
      places: [],
      total: { areas: 0, devices: 0, places: 0 },
    };
  }

  const rooms: { area: DrawnArea; floor: string | null }[] = [
    ...home.floors.flatMap((floor) =>
      floor.areas.map((area) => ({ area, floor: floor.name })),
    ),
    ...home.loose.map((area) => ({ area, floor: null })),
  ];

  const areas = rooms
    .filter(({ area, floor }) => fits(words, [area.name, floor]))
    .map(({ area, floor }) => ({
      fit: fitOf(area.name, words),
      plain: area.name,
      found: {
        kind: "area" as const,
        id: area.id,
        name: markName(area.name, words),
        icon: area.icon,
        floor,
        devices: area.devices.length,
        path: `/xray/area/${encodeURIComponent(area.id)}`,
      },
    }))
    .sort(byFit);

  const things = [
    ...rooms.flatMap(({ area, floor }) =>
      area.devices.map((device) => ({ device, area: area.name, floor })),
    ),
    ...home.noRoom.map((device) => ({ device, area: null, floor: null })),
  ];

  const devices = things
    .filter(({ device, area, floor }) =>
      fits(words, [device.name, area, floor]),
    )
    .map(({ device, area, floor }) => ({
      fit: fitOf(device.name, words),
      plain: device.name,
      found: {
        kind: "device" as const,
        id: device.id,
        name: markName(device.name, words),
        device,
        area,
        floor,
        path: focusPath(device.id),
      },
    }))
    .sort(byFit);

  const foundPlaces = places()
    .filter((place) => fits(words, [place.name]))
    .map((place) => ({
      fit: fitOf(place.name, words),
      plain: place.name,
      found: {
        kind: "place" as const,
        id: place.id,
        name: markName(place.name, words),
        place,
        path: placePath(place.id),
      },
    }))
    .sort(byFit);

  return {
    areas: areas.slice(0, SHOWN.areas).map(({ found }) => found),
    devices: devices.slice(0, SHOWN.devices).map(({ found }) => found),
    places: foundPlaces.slice(0, SHOWN.places).map(({ found }) => found),
    total: {
      areas: areas.length,
      devices: devices.length,
      places: foundPlaces.length,
    },
  };
};
