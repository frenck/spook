import { selectorHelp } from "./selector-help.ts";
import { nestedOption } from "./selector-nested.ts";

export type SelectorSnippet = { text: string; suggest: boolean };

// What a chosen key leaves behind. A key that holds more opens its block, so
// the next suggestions are the ones that belong inside.
export function selectorSnippet(
  selector: string | undefined,
  key: string,
  indent: number,
): SelectorSnippet {
  const line = "\n" + " ".repeat(indent + 2);
  const open = { text: key + ":" + line + "$0", suggest: true };

  if (!selector) {
    const configurable = selectorHelp(key).some(
      ({ name }) => name !== "read_only",
    );
    return configurable ? open : { text: key + ": {}$0", suggest: false };
  }

  const child = nestedOption(selector, key);
  switch (child?.shape) {
    case "map":
    case "maps":
      return open;
    case "names":
      return {
        text: [key + ":", "${1:name}:", "  selector:", "    $0"].join(line),
        suggest: false,
      };
    case "list":
      return { text: key + ":" + line + "- $0", suggest: false };
    default:
      return { text: key + ": $0", suggest: false };
  }
}
