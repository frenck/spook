/**
 * How tall a tile of the Energy lens has to be, so nothing on it gets cut:
 * not the name of a room, not a sentence. The name is the tile, so when
 * its number does not fit beside it, the number moves to a line of its
 * own; a sentence that does not fit on one line wraps to two.
 *
 * A name longer than its tile wraps as well. The layout places the tiles
 * before they are drawn, so this guesses the
 * width of a text from its length, on the wide side: a tile with a line to
 * spare beats a name with an ellipsis.
 */
import type { Translate } from "./composables/strings";
import {
  columnsIn,
  COLUMN_WIDTH,
  CORNER_INSET,
  PITCH,
  type DrawnArea,
} from "./xray";
import type { EnergyRoom, EnergyWhen } from "./xray-energy-home";
import { amountOf, footSentence, sensorsSentence } from "./xray-energy-words";

// The padding of a tile on both sides, and its border.
const INSET = 12 + 12 + 2;
// One line of the head, and one of a sentence.
const HEAD_LINE = 20;
const SENTENCE_LINE = 15;
// Between the name and its number: the `gap-x-3` of the tile.
const NAME_GAP = 12;
// The number in the head of a tile, and its unit: `[data-tile]` of
// `xray-energy.css`.
const AMOUNT_SIZE = 20;
const UNIT_SIZE = 13;

/** About how wide a text is, in pixels, at this size. */
const widthOf = (text: string, size: number, bold = false): number =>
  text.length * size * (bold ? 0.62 : 0.58);

/** How many lines a text takes in this width. */
const linesOf = (text: string, size: number, width: number): number =>
  Math.max(1, Math.ceil(widthOf(text, size) / width));

/**
 * What a tile draws under its head: a line, with or without the bar above
 * it. A room without either draws nothing there, and gets no room for it.
 */
interface Under {
  bar: boolean;
  line: string;
}

// The bar: its margin and its track. The line under it: its margin and
// one line; without the bar, a wider margin.
const BAR = 10 + 5;
const LINE_UNDER_BAR = 6 + SENTENCE_LINE;
const LINE_ALONE = 10 + SENTENCE_LINE;
// Over the squares: their `pt-2`.
const OVER_SQUARES = 8;

/**
 * The height of a tile: its head, with the name and what is right of it,
 * the bar and the line under it, the squares, and the foot.
 */
const heightOf = (
  area: DrawnArea,
  width: number,
  name: number,
  right: number,
  under: Under | undefined,
  foot: string,
): number => {
  const inner = width - INSET;
  // A name too long for its tile wraps too, beside its icon.
  const nameLines = Math.max(1, Math.ceil(name / inner));
  const head =
    nameLines === 1 && name + NAME_GAP + right <= inner
      ? HEAD_LINE
      : (nameLines + 1) * HEAD_LINE;

  // The sentences: each wraps as far as it has to.
  const extra = (text: string | undefined, size: number) =>
    text === undefined ? 0 : (linesOf(text, size, inner) - 1) * SENTENCE_LINE;

  const underHeight =
    under === undefined
      ? 0
      : (under.bar ? BAR + LINE_UNDER_BAR : LINE_ALONE) + extra(under.line, 12);

  const squares =
    area.devices.length === 0
      ? 0
      : OVER_SQUARES +
        Math.ceil(area.devices.length / columnsIn(width)) * PITCH;

  // Padding, the head, what is under it, the squares, the foot, padding
  // and the border.
  return 11 + head + underHeight + squares + 21 + extra(foot, 12) + 10 + 2;
};

/** What a tile says that does not change with every number read. */
const textsOf = (
  room: EnergyRoom,
  when: EnergyWhen,
  setUp: boolean,
  t: Translate,
) => ({
  sensors: sensorsSentence(room, when, t),
  foot: footSentence(room, when, setUp, t).text,
});

/**
 * The line under the bar of a counted room by its widest form, not the one
 * of this moment: from 100% to off right now, it changes with every number
 * read, and a tile that grows a line moves the whole house.
 */
const widestShare = (when: EnergyWhen, t: Translate): string =>
  [
    t(`xray.energy.tile.share_${when}`, { share: 100 }),
    t(`xray.energy.tile.under_one_${when}`),
    t(`xray.energy.tile.zero_${when}`),
    t(`xray.energy.tile.unknown_${when}`),
  ].reduce((widest, text) =>
    widthOf(text, 12) > widthOf(widest, 12) ? text : widest,
  );

/** The height of the tile of this area, at this width. */
export const energyTileHeight = (
  area: DrawnArea,
  width: number,
  room: EnergyRoom,
  options: {
    when: EnergyWhen;
    setUp: boolean;
    language: string;
    t: Translate;
  },
): number => {
  const texts = textsOf(room, options.when, options.setUp, options.t);

  // The head: the icon, the name, and its number or its device count.
  const name = 18 + 7 + widthOf(area.name, 13.5, true);
  // The number by a wide one of its kind, not the one of this moment: a
  // tile that grows and shrinks every few seconds moves the whole house.
  // Also when there is no number right now: it comes back.
  const wide = amountOf(
    options.when === "now" ? 99_990 : 999.9,
    options.when,
    options.language,
  );
  const right = room.counted
    ? widthOf(wide.number, AMOUNT_SIZE, true) +
      2 +
      // The unit is drawn in medium, wider than plain text guesses.
      widthOf(wide.unit, UNIT_SIZE, true) +
      (room.atLeast ? widthOf(options.t("xray.energy.at_least"), 12) + 4 : 0)
    : widthOf(String(room.devices), 12);
  return heightOf(
    area,
    width,
    name,
    right,
    room.counted
      ? { bar: true, line: widestShare(options.when, options.t) }
      : texts.sensors === undefined
        ? undefined
        : { bar: false, line: texts.sensors },
    texts.foot,
  );
};

/**
 * The height of a tile in Always on, at this width: the same tile, with
 * watts in its head, kWh a day under its bar, and at its foot how many
 * measure or why I cannot tell yet.
 */
export const alwaysOnTileHeight = (
  area: DrawnArea,
  width: number,
  texts: {
    /** It has a number in its head; else its device count. */
    amount: boolean;
    /** The line under the bar. */
    line: string | undefined;
    foot: string;
    devices: number;
    language: string;
  },
): number => {
  const name = 18 + 7 + widthOf(area.name, 13.5, true);
  const wide = amountOf(9_990, "now", texts.language);
  const right = texts.amount
    ? widthOf(wide.number, AMOUNT_SIZE, true) +
      2 +
      widthOf(wide.unit, UNIT_SIZE, true)
    : widthOf(String(texts.devices), 12);
  const under =
    texts.line === undefined
      ? undefined
      : { bar: texts.amount, line: texts.line };
  return heightOf(area, width, name, right, under, texts.foot);
};

/**
 * What a line under the number of No room yet in Always on adds to its
 * height: its margin, and every line it wraps to in the narrow corner.
 */
export const alwaysOnCornerLineHeight = (line: string | undefined): number =>
  line === undefined
    ? 0
    : 6 + linesOf(line, 12, COLUMN_WIDTH - CORNER_INSET) * SENTENCE_LINE;
