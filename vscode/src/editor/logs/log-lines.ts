import { withoutColors } from "../diagnostics/redaction.ts";

// A log can have tens of thousands of lines, and a line can be as long as what
// an integration received. This is the most that is looked at.
const longestLine = 2000;
const furthest = 400;

export type Lines = {
  lineCount: number;
  lineAt(line: number): { text: string };
};

type LogHeader = {
  // Without a zone in an older Home Assistant.
  time: string;
  level: string;
  logger: string;
  message: string;
};

// How Home Assistant starts an entry. See homeassistant/util/logging.py.
const header =
  /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d(?:\.\d{3})?)([+-]\d\d:\d\d)? (DEBUG|INFO|WARNING|ERROR|CRITICAL) \(.*?\) \[([^\]\s]{1,200})\] ?(.*)$/;
// Python writes these when Home Assistant crashed.
const crash =
  /^(?:Fatal Python error: |(?:Current t|T)hread 0x[\da-f]+ .*most recent call first)/;

export function lineText(lines: Lines, line: number) {
  return lines.lineAt(line).text.slice(0, longestLine);
}

export function headerOf(text: string): LogHeader | undefined {
  const found = header.exec(withoutColors(text));
  if (!found) return;
  const [, day, clock, zone = "", level, logger, message] = found;
  return { time: day + "T" + clock + zone, level, logger, message };
}

// Whether a line is part of what Home Assistant wrote. Any program can call its
// log like this.
export function inHomeAssistantLog(lines: Lines, line: number) {
  const last = Math.max(0, line - furthest);
  for (let at = line; at >= last; at--) {
    const text = lineText(lines, at);
    if (crash.test(text) || headerOf(text)) return true;
  }
  return false;
}

// The entry that a line belongs to. A message and a traceback go on after the
// line that has the time.
export function entryAt(lines: Lines, line: number) {
  const texts: string[] = [];
  const first = Math.max(0, line - furthest);
  let found: LogHeader | undefined;
  for (let at = line; at >= first && !found; at--) {
    const text = lineText(lines, at);
    found = headerOf(text);
    texts.unshift(found ? found.message : text);
  }
  if (!found) return;

  const last = Math.min(lines.lineCount - 1, line + furthest);
  for (let at = line + 1; at <= last; at++) {
    const text = lineText(lines, at);
    if (headerOf(text)) break;
    texts.push(text);
  }
  return { ...found, message: texts.join("\n").trimEnd() };
}
