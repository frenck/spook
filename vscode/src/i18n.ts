// The same renderers also run in tests and offline tooling without a VS Code host.
import type { l10n } from "vscode";

export let locale = "en";
let translator: typeof l10n | undefined;

export function initializeTranslations(language: string, api: typeof l10n) {
  try {
    locale = Intl.getCanonicalLocales(language || "en")[0];
  } catch {
    locale = "en";
  }
  translator = api;
  pluralRules = undefined;
  numbers = undefined;
  textOrder = nameOrder = undefined;
  ago = agoInFull = undefined;
}

// Modules can be loaded before the extension host supplies its display language.
let textOrder: Intl.Collator | undefined;
let nameOrder: Intl.Collator | undefined;

export function compareText(a: string, b: string) {
  textOrder ??= new Intl.Collator(locale);
  return textOrder.compare(a, b);
}

export function compareNames(a: string, b: string) {
  nameOrder ??= new Intl.Collator(locale, {
    numeric: true,
    sensitivity: "base",
  });
  return nameOrder.compare(a, b);
}

// VS Code makes a link of `[text](command:...)` in a notification or a prompt,
// and selecting it runs that command. Anybody can give a device or a file such a
// name. What goes into a translated text is safe, so this is only for a message
// that is put together in another way.
export function withoutLinks(text: string) {
  return text.replace(/\]\((?=https?:\/\/|command:|file:)/gi, "] (");
}

export function t(message: string, ...args: (string | number)[]): string {
  const values = args.map((value) =>
    typeof value === "string" ? withoutLinks(value) : value,
  );
  if (translator) return translator.t(message, ...values);
  return values.length
    ? message.replace(/\{(\d+)\}/g, (key, index: string) =>
        String(values[Number(index)] ?? key),
      )
    : message;
}

// Translate diagnostic prose and trace labels only on exact catalog matches.
// Never pass arbitrary server text through VS Code's format-string parser.
export function serverText(message: string): string {
  const bundle = translator?.bundle;
  return bundle && Object.hasOwn(bundle, message) ? bundle[message] : message;
}

// VS Code language packs and Home Assistant use different resource names.
export function homeAssistantLanguage(language: string): string {
  switch (language.toLowerCase()) {
    case "pt-br":
      return "pt-BR";
    case "zh-cn":
    case "zh-hans":
      return "zh-Hans";
    case "zh-tw":
    case "zh-hant":
      return "zh-Hant";
    default:
      return language;
  }
}

// Extra CLDR forms live only in the locales that use them. The English
// plural is the fallback key for languages without a dedicated form.
let pluralRules: Intl.PluralRules | undefined;
let numbers: Intl.NumberFormat | undefined;
export function pluralKey(count: number, one: string, other: string) {
  pluralRules ??= new Intl.PluralRules(locale);
  const category = pluralRules.select(count);
  if (category === "one") return one;
  if (category === "other") return other;
  const key = other + "#" + category;
  return translator?.bundle && Object.hasOwn(translator.bundle, key)
    ? key
    : other;
}

export function countText(
  count: number,
  one: string,
  other: string,
  ...args: (string | number)[]
) {
  numbers ??= new Intl.NumberFormat(locale);
  return t(pluralKey(count, one, other), numbers.format(count), ...args);
}

export function listText(items: string[]) {
  return new Intl.ListFormat(locale).format(items);
}

// A few by name, and how many more there are.
export function fewText(items: string[], most = 3) {
  const more = items.length - most;
  return listText([
    ...items.slice(0, most),
    ...(more > 0 ? [t("{0} more", more)] : []),
  ]);
}

// Say from what moment something is. Only another day needs its date. Without
// a time zone this is the clock of this computer.
export function momentText(at: number, now = Date.now(), timeZone?: string) {
  const day = new Intl.DateTimeFormat("en", { dateStyle: "short", timeZone });
  return new Intl.DateTimeFormat(locale, {
    timeStyle: "short",
    ...(day.format(at) !== day.format(now) && { dateStyle: "medium" }),
    timeZone,
  }).format(at);
}

const agoSteps = [
  ["year", 365 * 1440],
  ["month", 30 * 1440],
  ["week", 7 * 1440],
  ["day", 1440],
  ["hour", 60],
  ["minute", 1],
] as const;
let ago: Intl.RelativeTimeFormat | undefined;
let agoInFull: Intl.RelativeTimeFormat | undefined;

function agoStep(at: number, now: number, weeks: boolean) {
  const minutes = Math.floor((now - at) / 60_000);
  const step = agoSteps.find(
    ([unit, size]) => minutes >= size && (weeks || unit !== "week"),
  );
  return step && ([-Math.floor(minutes / step[1]), step[0]] as const);
}

// The day as well, also when it is today.
export function dateTimeText(at: number) {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(at);
}

// Say how long ago something was. This is true for a minute at most.
export function agoText(at: number, now = Date.now()) {
  const step = agoStep(at, now, false);
  if (!step) return t("Just now");

  ago ??= new Intl.RelativeTimeFormat(locale, { style: "short" });
  return ago.format(...step);
}

// The same for what can wait for weeks, and without short forms.
export function longAgoText(at: number, now = Date.now()) {
  const step = agoStep(at, now, true);
  if (!step) return t("Just now");

  agoInFull ??= new Intl.RelativeTimeFormat(locale);
  return agoInFull.format(...step);
}
