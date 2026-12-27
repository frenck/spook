import { t } from "../../../i18n.ts";
import { lineBreakOf, lineStart } from "../../yaml/lines.ts";
import { snippetId } from "../ids/new-id.ts";
import { configurationSuggestions } from "./configuration-key.ts";

type Snippet = { label: string; start: number; insert: string };

export function templateSnippets(
  text: string,
  offset: number,
  area: string,
  existing?: { key: string }[],
): Snippet[] {
  const line = lineStart(text, offset);
  const prefix = /^( *)-( *)(\w*)$/.exec(text.slice(line, offset));
  if (!prefix || (!prefix[2] && prefix[3])) return [];
  const tail = text.slice(offset);
  if (!/^ *(?:\r?\n|$)/.test(tail)) return [];
  // A sibling key below the cursor would become part of the new block.
  const next = /^( *)[^ #\r\n]/m.exec(tail);
  if (next && next[1].length > prefix[1].length) return [];

  const space = prefix[2] ? "" : " ";
  const start = offset - prefix[3].length;
  const source = space
    ? text.slice(0, offset) + space + text.slice(offset)
    : text;
  const keys =
    !space && existing
      ? existing
      : configurationSuggestions(source, offset + space.length, area);
  if (!keys.some(({ key }) => key === "use_blueprint")) return [];

  // Include the dash and its padding in the column of the first key.
  const eol = lineBreakOf(text);
  const sibling = eol + " ".repeat(start - line + space.length);
  const child = sibling + "  ";
  return [
    {
      label: "sensor · " + t("Template sensor"),
      start,
      insert:
        space +
        "sensor:" +
        child +
        '- name: "${1:Sensor name}"' +
        child +
        "  unique_id: " +
        snippetId() +
        child +
        "  state: \"{{ states('${2:sensor.example}') }}\"$0",
    },
    {
      label: "binary_sensor · " + t("Template binary sensor"),
      start,
      insert:
        space +
        "binary_sensor:" +
        child +
        '- name: "${1:Binary sensor name}"' +
        child +
        "  unique_id: " +
        snippetId() +
        child +
        "  state: \"{{ is_state('${2:binary_sensor.example}', 'on') }}\"$0",
    },
    {
      label: "use_blueprint · " + t("Template blueprint"),
      start,
      insert:
        space +
        "use_blueprint:" +
        child +
        "path: $1" +
        child +
        "input:" +
        child +
        "  $0" +
        sibling +
        "unique_id: " +
        snippetId(),
    },
  ];
}
