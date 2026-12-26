import type { Remote } from "../../connection/session.ts";
import { entriesOf } from "../diagnostics/diagnostics-data.ts";
import {
  type LogEntry,
  parseLogs,
  placeLogs,
} from "../diagnostics/diagnostics-model.ts";
import { redact } from "../diagnostics/redaction.ts";
import { framesOf, tracebackStart } from "../diagnostics/traceback.ts";
import { entryAt, headerOf, type Lines, lineText } from "./log-lines.ts";

const wentWrong = new Set(["WARNING", "ERROR", "CRITICAL"]);

// An entry in the way Home Assistant lists them. What it does not say in the
// log, like how often it happened, is not in there.
function listedEntry(lines: Lines, line: number) {
  const entry = entryAt(lines, line);
  if (!entry || !wentWrong.has(entry.level)) return;
  const { logger: name, level, message, time } = entry;
  return [{ name, level, message, timestamp: time, first_occurred: time }];
}

// The error or warning that a line is part of. Only the home it is from can say
// which integration that was.
export async function errorAt(lines: Lines, line: number, remote?: Remote) {
  const listed = listedEntry(lines, line);
  if (!listed) return;
  const entries = remote
    ? await entriesOf(remote.client, listed)
    : placeLogs(parseLogs(listed) ?? [], undefined);
  return entries?.[0];
}

const raisedAt = ({ exception }: LogEntry) => framesOf(exception).at(-1);

// Home Assistant puts the same error in its list once, with the last few texts
// it had. The same words from another place are another error. Without a
// traceback, a log does not say from where.
export function isSameError(listed: LogEntry, written: LogEntry) {
  const places = [raisedAt(listed), raisedAt(written)];
  const words = written.messages[0].trim();
  return (
    (places.includes(undefined) || places[0] === places[1]) &&
    listed.logger === written.logger &&
    listed.level === written.level &&
    listed.raised === written.raised &&
    listed.messages.some((message) => message.trim() === words)
  );
}

// Whether an error can start with this line. Parsing all of it for each error in
// a long log takes too long.
function canStart(error: LogEntry, text: string) {
  const header = headerOf(text);
  if (header?.logger !== error.logger || header.level !== error.level)
    return false;
  const start = redact(header.message).trim();
  return (
    start === tracebackStart.trim() ||
    error.messages.some((message) => message.trim().startsWith(start))
  );
}

// Where an error of the list is in the text of a log, the last time it happened.
export function lineOfError(text: string, error: LogEntry) {
  const texts = text.split("\n");
  const lines = {
    lineCount: texts.length,
    lineAt: (line: number) => ({ text: texts[line] }),
  };
  for (let line = texts.length - 1; line >= 0; line--) {
    if (!canStart(error, lineText(lines, line))) continue;
    const [written] = parseLogs(listedEntry(lines, line)) ?? [];
    if (written && isSameError(error, written)) return line;
  }
}
