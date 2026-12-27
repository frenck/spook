import { mapping, mappings } from "../../../protocol/values.ts";

// A text in a dashboard that makes a card do more than show it.
export type OutsideAccess = {
  text: string;
  // The text and the option it is in. What is fine for one option of one type
  // of card says nothing about another.
  key: string;
  // It loads something from another place, or it is code. Without this it can
  // still put an address together, like a template does.
  waits: boolean;
};

type Place = {
  // The type of the card, or what else has this option.
  owner: string;
  // The custom cards it is in, with the option that leads here.
  around: string;
  option: string[];
  // A custom card reads it, or a template for one.
  custom: boolean;
};

// What code looks like in the options of a custom card. A card that is part of
// Home Assistant never runs what is in its options.
const code =
  /\[\[\[|\$\{|=>|`|\$(?:ex|fn)\b|<script|EVAL:|[\s"'/]on[a-z]+\s*=/i;

// Options that are code without looking like it. A card that is not in here can
// do the same, and there is no way to tell from the outside.
const codeOptions =
  /^(?:data_generator|transform|formatter|modify|config_template_card_\w+|\w+_javascript)$/i;
const codeOptionsOf: Record<string, RegExp> = {
  "custom:config-template-card": /^(?:static)?variables$/i,
  "custom:plotly-graph": /^(?:map_\w+|filter|fn)$/i,
};

// These only do something after a tap, and taps do nothing in the preview.
const onlyAfterTap = new Set(["url_path", "navigation_path"]);

// The options with text in them that Home Assistant has itself for a dashboard,
// a view or a section. Any other one is there for a custom card.
const homeOptions = new Set([
  "back_path",
  "background",
  "icon",
  "path",
  "theme",
  "title",
  "type",
  "visibility",
  "visible",
]);

// A browser is generous in how an address can be written: with one slash or
// none, backslashes, tabs, or with every sign written as a number.
const wholeAddress = /^(?:https?|wss?|ftp):|^\/\//i;
const anAddress = /\/\/|(?:https?|wss?|ftp):/i;
const ownAddress = /(?:https?|wss?|ftp):|(?:^|["'(=,\s])\/\/[\w[]/i;
const loader =
  /!\[|url\(|image-set\(|@import|src(?:set)?\s*=|poster\s*=|background\s*=|<\s*(?:link|image|use|object|embed|base|feimage)\b/i;
const page = /javascript:|data:text\/html|srcdoc/i;

// Most of these only answer. Some start something, like a webhook, also when a
// picture has it as its address. These are pictures, sound and video.
const media = new Set([
  "brands",
  "camera_proxy",
  "camera_proxy_stream",
  "hls",
  "image",
  "image_proxy",
  "image_proxy_stream",
  "map_tiles",
  "media_player_proxy",
  "nest",
  "plex_image_proxy",
  "reolink",
  "tts_proxy",
  "unifiprotect",
]);

const signs: Record<string, string> = {
  amp: "&",
  bsol: "\\",
  colon: ":",
  commat: "@",
  equals: "=",
  excl: "!",
  lpar: "(",
  lsqb: "[",
  newline: "\n",
  period: ".",
  sol: "/",
  tab: "\t",
};

const signOf = (number: number) =>
  number <= 0x10ffff ? String.fromCodePoint(number) : "";

// The text the way a browser can end up reading it.
function* readings(text: string) {
  const read = text
    .replace(/&#x([0-9a-f]{1,8});?/gi, (_, hex: string) =>
      signOf(parseInt(hex, 16)),
    )
    .replace(/&#(\d{1,8});?/g, (_, number: string) => signOf(Number(number)))
    .replace(
      /&([a-z]{2,8});/gi,
      (all, name: string) => signs[name.toLowerCase()] ?? all,
    )
    .replace(/%([0-9a-f]{2})/gi, (_, hex: string) => signOf(parseInt(hex, 16)));
  // In a style, a backslash and a number is a sign as well.
  const styled = read.replace(/\\([0-9a-f]{1,6})\s?/gi, (_, hex: string) =>
    signOf(parseInt(hex, 16)),
  );
  for (const each of new Set([read, styled]))
    yield each
      .replace(/[\t\r\n]/g, "")
      .replace(/^[\0-\x20]+/, "")
      .replaceAll("\\", "/");
}

function startsSomething(text: string) {
  for (const [, name] of text.matchAll(
    /(?<![\w-]\/?)api\/+([^/?#\s"'()<>]*)/gi,
  ))
    if (!media.has(name) || text.includes("..")) return true;
  return false;
}

function loads(text: string, custom: boolean) {
  for (const read of readings(text))
    if (
      wholeAddress.test(read) ||
      page.test(read) ||
      startsSomething(read) ||
      (custom && ownAddress.test(read)) ||
      (anAddress.test(read) && loader.test(read))
    )
      return true;
  return false;
}

const isCodeOption = ({ owner, option, custom }: Place) =>
  custom &&
  option.some(
    (name) => codeOptions.test(name) || codeOptionsOf[owner]?.test(name),
  );

const isLink = ({ owner, option }: Place) =>
  onlyAfterTap.has(option.at(-1) ?? "") ||
  (owner === "weblink" && option[0] === "url");

const canMakeAddress = (text: string) => /\{[{%]|<[a-z]/i.test(text);

const pathOf = ({ around, owner, option }: Place) =>
  `${around}${owner}.${option.join(".")}`;

function* walk(value: unknown, place: Place): Generator<OutsideAccess> {
  const { custom } = place;
  const looksWrong = (text: string) =>
    (custom && code.test(text)) || (!isLink(place) && loads(text, custom));
  const found = (text: string, waits: boolean) => ({
    text,
    key: `${pathOf(place)}|${text}`,
    waits,
  });

  if (typeof value === "string") {
    const waits = isCodeOption(place) || looksWrong(value);
    if (waits || custom || canMakeAddress(value)) yield found(value, waits);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) yield* walk(item, place);
    return;
  }
  if (!mapping(value)) return;

  let here = place;
  if (typeof value.type === "string")
    here = {
      owner: value.type,
      around: custom ? `${pathOf(place)}>` : place.around,
      option: [],
      custom: custom || value.type.startsWith("custom:"),
    };
  for (const [name, child] of Object.entries(value)) {
    if (looksWrong(name)) yield found(name, true);
    yield* walk(child, { ...here, option: [...here.option, name] });
  }
}

// What there is to know about a card, or about an option of the dashboard, a
// view or a section. Custom cards keep templates of their own in those.
export const outsideTexts = (
  value: unknown,
  owner = "",
  option?: string,
): Generator<OutsideAccess> =>
  walk(value, {
    owner,
    around: "",
    option: option === undefined ? [] : [option],
    custom: !!owner && !homeOptions.has(option ?? ""),
  });

// The same for a whole dashboard, the way Home Assistant has it.
export function* foundIn(dashboard: Record<string, unknown>) {
  yield* options(dashboard, "dashboard", ["views"]);
  for (const view of mappings(dashboard.views)) {
    yield* options(view, "view", ["cards", "badges", "sections", ...ends]);
    yield* cards(view);
    yield* sections(view);
    for (const end of ends)
      for (const around of mappings([view[end]])) {
        yield* options(around, "view", ["card", "badges"]);
        yield* cards({ cards: [around.card], badges: around.badges });
      }
  }
}

const ends = ["header", "footer"];

function* options(
  value: Record<string, unknown>,
  owner: string,
  without: readonly string[],
) {
  for (const [name, option] of Object.entries(value))
    if (!without.includes(name)) yield* outsideTexts(option, owner, name);
}

function* cards(list: Record<string, unknown>) {
  yield* outsideTexts(list.cards);
  yield* outsideTexts(list.badges);
}

function* sections(list: Record<string, unknown>): Generator<OutsideAccess> {
  for (const section of mappings(list.sections)) {
    yield* options(section, "section", ["cards", "sections"]);
    yield* cards(section);
    yield* sections(section);
  }
}

// Where the addresses in a text lead to, without the rest of them.
export function originsIn(text: string) {
  const found = new Set<string>();
  for (const [address] of text.matchAll(
    /\b(?:https?|wss?):\/\/[^/\s"'()<>\\,?#]+/gi,
  ))
    try {
      found.add(new URL(address).origin);
    } catch {
      // A template makes the rest of it.
    }
  return [...found];
}
