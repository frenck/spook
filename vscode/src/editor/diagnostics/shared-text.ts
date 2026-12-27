import { type LogEntry, stamp } from "./diagnostics-model.ts";
import type { Integration } from "./integrations.ts";
import { clip, clipMiddle, forSharing } from "./redaction.ts";
import { fewerFrames } from "./traceback.ts";

// A log entry as somebody else gets to read it: Copilot, or who gets a report.
// Always in English, like the log itself.

const copilotLimit = 6000;
const messageLimit = 2000;
// The first frames, the last ones, and how long a line of code can be. What is
// too long loses the end of its lines before it loses a frame.
const tracebackSizes = [
  [3, 10, 250],
  [3, 10, 80],
  [3, 3, 80],
  [0, 0, 80],
];

function describe({ domain, name, custom, ...more }: Integration) {
  const parts = [
    `${forSharing(name)} (${domain})`,
    custom ? "custom" : "built-in",
  ];
  if (more.replacesBuiltIn) parts.push("replaces the built-in one");
  if (more.version && custom) parts.push("version " + more.version);
  return parts.join(", ");
}

function facts(
  entry: LogEntry,
  integrations: Integration[],
  homeassistant: string | undefined,
) {
  const origin = integrations.map(describe).join(", or ");
  return [
    "Home Assistant: " + (homeassistant ?? "unknown"),
    "Integration: " + (origin || "unknown"),
    "Level: " + forSharing(entry.level),
    "Logger: " + forSharing(clip(entry.logger, 200)),
  ];
}

export function reportText(
  entry: LogEntry,
  integrations: Integration[],
  homeassistant: string | undefined,
) {
  const { source, count, first, last, messages, exception } = entry;
  const lines = facts(entry, integrations, homeassistant);
  if (source) lines.push("Source: " + forSharing(source));
  lines.push("Occurrences: " + count);
  if (first !== undefined) lines.push("First: " + stamp(first));
  if (last !== undefined) lines.push("Last: " + stamp(last));
  lines.push("", ...messages.map(forSharing));
  if (exception) lines.push("", forSharing(exception));
  return lines.join("\n") + "\n";
}

// Chat makes a file or a tool of `#`, and an agent of `@`.
export function plainForChat(text: string) {
  return text
    .replace(/\b[a-z][a-z0-9+.-]{1,15}:\/\/\S+/gi, "[URL]")
    .replaceAll("#", "＃")
    .replaceAll("@", "＠");
}

// How long it is in quotes, where a quote or a line break takes more room.
function quoted(text: string) {
  return JSON.stringify(text).length;
}

function fitInQuotes(text: string, limit: number) {
  let room = limit;
  let fitting = text;
  while (quoted(fitting) > limit) {
    room -= 100;
    fitting = clipMiddle(text, room);
  }
  return fitting;
}

export function copilotText(
  entry: LogEntry,
  integrations: Integration[],
  homeassistant: string | undefined,
) {
  const lines = facts(entry, integrations, homeassistant);
  const message = plainForChat(forSharing(entry.messages[0]));
  const start = [
    plainForChat(lines.join("\n")),
    fitInQuotes(message, messageLimit),
  ].join("\n\n");
  if (!entry.exception) return start;

  const room = copilotLimit - quoted(start + "\n\n");
  const whole = plainForChat(forSharing(entry.exception));
  let traceback = "";
  for (const size of tracebackSizes) {
    traceback = fewerFrames(whole, size);
    if (quoted(traceback) <= room) break;
  }
  return start + "\n\n" + fitInQuotes(traceback, room);
}
