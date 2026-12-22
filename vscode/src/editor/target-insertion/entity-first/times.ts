import { clockTime } from "../../yaml/line-end/values.ts";
import { fold } from "../target-blocks.ts";
import type { TargetSlot } from "../target-slot.ts";

export type SpokenRow = {
  label: string;
  // The lines of the row, without its dash.
  lines: string[];
};

const clock = /^([01]?\d|2[0-3]):([0-5]\d?)?$/;

function time(text: string) {
  const match = clock.exec(text);
  if (!match) return;
  const [, hour, minute = ""] = match;
  return hour.padStart(2, "0") + ":" + minute.padEnd(2, "0") + ":00";
}

const quote = (text: string) => JSON.stringify(text);

const units = {
  s: { key: "seconds", per: 60 },
  m: { key: "minutes", per: 60 },
  h: { key: "hours", per: 24 },
} as const;

function trigger(text: string): string[] | undefined {
  const at = time(text.replace(/^at /, ""));
  if (at) return ["trigger: time", "at: " + quote(at)];

  const sun =
    /^(?:at )?(sunrise|sunset)$/.exec(text) ??
    /^(sunrise|sunset) ?([+-]) ?(\d.*)$/.exec(text);
  if (sun) {
    const [, event, sign, offset] = sun;
    const lines = ["trigger: sun", "event: " + event];
    if (!sign) return lines;
    const duration = clockTime(offset);
    return duration
      ? [...lines, "offset: " + quote(sign + duration)]
      : undefined;
  }

  const away = /^(\d.*?) (before|after) (sunrise|sunset)$/.exec(text);
  if (away) {
    const duration = clockTime(away[1]);
    if (!duration) return;
    const sign = away[2] === "before" ? "-" : "+";
    return [
      "trigger: sun",
      "event: " + away[3],
      "offset: " + quote(sign + duration),
    ];
  }

  const every =
    /^every (?:(\d+) ?)?(s|m|h)(?:ec(?:ond)?s?|in(?:ute)?s?|(?:ou)?rs?)?$/.exec(
      text,
    );
  if (every) {
    const count = Number(every[1] ?? 1);
    const { key, per } = units[every[2] as keyof typeof units];
    // The pattern starts over every minute, hour or day. Anything that does
    // not fit in there a whole number of times would skip a beat.
    if (!count || per % count) return;
    return ["trigger: time_pattern", key + ": " + quote("/" + count)];
  }

  if (/^(?:at )?start(?:up)?$/.test(text))
    return ["trigger: homeassistant", "event: start"];
  if (/^(?:at )?shutdown$/.test(text))
    return ["trigger: homeassistant", "event: shutdown"];
}

const weekdays = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const fullDays = [
  ...["monday", "tuesday", "wednesday", "thursday"],
  ...["friday", "saturday", "sunday"],
];

function days(text: string) {
  if (/^weekdays?$/.test(text)) return weekdays.slice(0, 5);
  if (/^weekends?$/.test(text)) return weekdays.slice(5);
  const found = text.split(/ (?:and )?/).map((word) => {
    const name = word.replace(/s$/, "");
    const index = weekdays.indexOf(name);
    return index < 0 ? fullDays.indexOf(name) : index;
  });
  if (!found.includes(-1))
    return weekdays.filter((_, index) => found.includes(index));
}

function condition(text: string): string[] | undefined {
  const some = days(text);
  if (some)
    return ["condition: time", "weekday:", ...some.map((day) => "  - " + day)];

  const range =
    /^(?:between |from )?(\S+) (?:and|to|until|-) (\S+)$/.exec(text) ??
    /^after (\S+) (?:and )?before (\S+)$/.exec(text);
  const [after, before] = range
    ? range.slice(1)
    : [/^after (\S+)$/.exec(text)?.[1], /^before (\S+)$/.exec(text)?.[1]];
  if (!after && !before) return;

  const limits = Object.entries({ after, before }).filter(
    (limit): limit is [string, string] => !!limit[1],
  );
  // One condition cannot mix the clock and the sun.
  if (limits.every(([, value]) => /^sun(?:rise|set)$/.test(value)))
    return [
      "condition: sun",
      ...limits.map(([key, value]) => `${key}: ${value}`),
    ];
  const clocks = limits.map(([key, value]) => [key, time(value)] as const);
  if (clocks.every(([, value]) => value))
    return [
      "condition: time",
      ...clocks.map(([key, value]) => key + ": " + quote(value!)),
    ];
}

function step(text: string): string[] | undefined {
  const duration = clockTime(
    text.replace(/^(?:wait|delay|pause)(?: for)? /, ""),
  );
  if (duration) return ["delay: " + quote(duration)];
}

const readers = { trigger, condition, action: step };

// Moments and durations, said the way people say them. These need no home.
export function spokenTime(
  query: string,
  kind: TargetSlot["kind"],
): SpokenRow | undefined {
  const text = fold(query).trim().replace(/\s+/g, " ");
  const lines = text ? readers[kind](text) : undefined;
  if (lines) return { label: text, lines };
}

// Examples to pick from, and to finish what someone started typing.
const phrases: Record<TargetSlot["kind"], string[]> = {
  trigger: [
    ...["sunset", "every 15m", "at 7:00", "sunrise", "every hour"],
    ...["every 5m", "startup", "shutdown"],
  ],
  condition: [
    ...["after sunset", "between 22:00 and 7:00", "weekdays", "weekend"],
    ...["before sunrise", "after 8:00", "between sunset and sunrise"],
  ],
  action: ["wait 5m", "delay 5m"],
};
const endings = [
  ...["m", "h", "s", ":00", ":30", ":00 and 22:00"],
  ...[" and 22:00", " and sunrise"],
];

// Unfinished words get suggestions as well. VS Code closes an empty list, and
// a digit does not open it again.
export function spokenTimes(
  query: string,
  kind: TargetSlot["kind"],
): SpokenRow[] {
  const exact = spokenTime(query, kind);
  if (exact) return [exact];

  const text = fold(query).trimStart().replace(/\s+/g, " ");
  if (!text) return phrases[kind].slice(0, 2).flatMap(row);

  const started = phrases[kind].filter((phrase) => phrase.startsWith(text));
  const said = text.replace(/ (?:a|an|and)? ?$/, "");
  const ended = /\d:?$|sun(?:rise|set)$/.test(said)
    ? endings.map((ending) => said + ending)
    : [];
  return [...started, ...ended].flatMap(row).slice(0, 4);

  function row(phrase: string) {
    return spokenTime(phrase, kind) ?? [];
  }
}
