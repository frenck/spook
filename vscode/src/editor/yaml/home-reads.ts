// Home Assistant reads a file as YAML 1.1, where a few plain words are not
// text. Spook reads YAML 1.2, which has almost none of those. These are the
// rules of the reader that Home Assistant uses.
const booleans = new Map([
  ["yes", true],
  ["no", false],
  ["true", true],
  ["false", false],
  ["on", true],
  ["off", false],
]);

const boolean =
  /^(?:yes|Yes|YES|no|No|NO|true|True|TRUE|false|False|FALSE|on|On|ON|off|Off|OFF)$/;

const nothing = /^(?:~|null|Null|NULL)?$/;

const wholeNumber = /^[-+]?(?:0b[01_]+|0x[\da-fA-F_]+|0[0-7_]+|0|[1-9][\d_]*)$/;
const decimal =
  /^(?:[-+]?\d[\d_]*\.[\d_]*(?:[eE][-+]\d+)?|\.\d[\d_]*(?:[eE][-+]\d+)?)$/;
const infinite = /^(?:[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/;

// Numbers with colons count in sixties: 17:30 is seventeen minutes and a half.
const sixties =
  /^[-+]?(?:[1-9][\d_]*(?::[0-5]?\d)+|\d[\d_]*(?::[0-5]?\d)+\.[\d_]*)$/;

const date =
  /^\d{4}-(?:\d\d-\d\d|\d\d?-\d\d?(?:[Tt]|[ \t]+)\d\d?:\d\d:\d\d(?:\.\d*)?(?:[ \t]*(?:Z|[-+]\d\d?(?::\d\d)?))?)$/;

export type HomeReading =
  | { type: "text" }
  | { type: "nothing" }
  | { type: "boolean"; value: boolean }
  | { type: "number"; value: number }
  | { type: "date" };

function counted(source: string) {
  const text = source.replaceAll("_", "");
  const sign = text.startsWith("-") ? -1 : 1;
  const digits = text.replace(/^[-+]/, "");
  if (digits.includes(":"))
    return (
      sign * digits.split(":").reduce((sum, part) => sum * 60 + Number(part), 0)
    );
  if (/^0[0-7]+$/.test(digits)) return sign * Number.parseInt(digits, 8);
  return sign * Number(digits);
}

// What Home Assistant makes of a word without quotes in a file.
export function homeReads(source: string): HomeReading {
  if (boolean.test(source))
    return { type: "boolean", value: booleans.get(source.toLowerCase())! };
  if (nothing.test(source)) return { type: "nothing" };
  if (infinite.test(source)) {
    const value = source.toLowerCase().endsWith("nan") ? NaN : Infinity;
    return { type: "number", value: source.startsWith("-") ? -value : value };
  }
  if (wholeNumber.test(source) || decimal.test(source) || sixties.test(source))
    return { type: "number", value: counted(source) };
  if (date.test(source)) return { type: "date" };
  return { type: "text" };
}

// Text that has to be in quotes, or something else is read in a file. The sign
// that merges two mappings is one as well. Home Assistant reads y and n as text,
// but YAML 1.1 has them as yes and no, and other tools go by that.
export function needsQuotes(text: string, isKey = false) {
  if (homeReads(text).type !== "text") return true;
  return text === "<<" || text === "=" || (!isKey && /^[yYnN]$/.test(text));
}
