import { clip, clipMiddle, redact, redactedLength } from "./redaction.ts";

export const tracebackStart = "Traceback (most recent call last):\n";

const leftOutMark = /^ {2}… (\d+) frames left out$/m;

function leftOut(count: number) {
  return `  … ${count} frames left out`;
}

function isFrame(line: string) {
  return line.includes('File "');
}

function countFrames(lines: string[]) {
  return lines.filter(isFrame).length;
}

// The lines with a place in the code. A dump of several threads has them for
// each, and only the one that crashed says what broke.
export function framesOf(text: string) {
  const threads = /^(?:Current t|T)hread 0x/m.test(text);
  const crashed = /^Current thread 0x.*(?:\n(?!Thread 0x).*)*/m.exec(text)?.[0];
  return (threads ? (crashed ?? "") : text).split("\n").filter(isFrame);
}

// The name of the exception that ended it, without what it says: that can have
// something private in it. Only from the line right after the last frame. What
// comes after that is a text of somebody.
export function exceptionType(traceback: string) {
  const start = traceback.lastIndexOf(tracebackStart);
  if (start < 0) return;

  const line = traceback
    .slice(start + tracebackStart.length)
    .split("\n")
    .find((line) => !/^\s/.test(line));
  const type = /^(?:\w+\.)*(_?[A-Z]\w{0,80})(?::|$)/.exec(line ?? "")?.[1];
  return type && redact(type) === type ? type : undefined;
}

// Without the end of a long line of code, a frame still says where it was.
function shorterCode(line: string, length: number) {
  return /^\s/.test(line) && !isFrame(line) ? clip(line, length) : line;
}

// Without what is private, and short enough for a page.
export function shortTraceback(written: string, limit: number) {
  // Of anything longer, redact() drops the end, where it says what broke.
  let text = redact(clipMiddle(written, redactedLength));
  if (text.length > limit) {
    const lines = text.split("\n").map((line) => shorterCode(line, 250));
    text = clipMiddle(lines.join("\n"), limit);
  }
  const lost = countFrames(written.split("\n")) - countFrames(text.split("\n"));
  return lost ? text.replace(/^…$/m, leftOut(lost)) : text;
}

// The first frames and the last ones, and how many there were in between. What
// an exception says is not part of a frame, so the first cause always stays.
export function fewerFrames(
  traceback: string,
  [first, last, length]: readonly number[],
) {
  const lines = traceback.split("\n");
  const shown = countFrames(lines);
  // A very long one has lost frames already.
  const gap = lines.findIndex((line) => leftOutMark.test(line));
  const lost = Number(leftOutMark.exec(traceback)?.[1] ?? 0);
  const before = lost ? countFrames(lines.slice(0, gap)) : shown;
  const start = Math.min(first, before);
  const end = Math.min(last, shown - (lost ? before : start));
  const count = shown + lost - start - end;

  const kept: string[] = [];
  let frame = 0;
  let told = false;
  for (const line of lines) {
    if (isFrame(line)) frame++;
    const between = frame > start && frame <= shown - end;
    if ((between && /^\s/.test(line)) || leftOutMark.test(line)) {
      if (!told) kept.push(leftOut(count));
      told = true;
    } else kept.push(shorterCode(clip(line, 4 * length), length));
  }
  return kept.join("\n");
}
