// A log with a great many lines, that counts what somebody reads of it. Asking
// for the whole text is an error.
export function largeLog(lines: string[], own: object = {}): any {
  const read: number[] = [];
  return {
    read,
    version: 1,
    isClosed: false,
    lineCount: lines.length,
    lineAt(line: number) {
      read.push(line);
      return { text: lines[line] };
    },
    getText() {
      throw new Error("Nothing asks for the whole log.");
    },
    ...own,
  };
}

export const headerLine = (
  message: string,
  { level = "ERROR", logger = "homeassistant.components.hue" } = {},
) =>
  `2026-12-26 10:00:00.123+01:00 ${level} (MainThread) [${logger}] ${message}`;
