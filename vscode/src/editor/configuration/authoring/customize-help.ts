import {
  type CancellationToken,
  CompletionItem,
  CompletionItemKind,
  Hover,
  type TextDocument,
  workspace,
} from "vscode";

import { countText, t } from "../../../i18n.ts";
import { targetCard } from "../../hover/hover-card.ts";
import { hoverContents } from "../../hover/hover-markdown.ts";
import { rangeOf } from "../../yaml/ranges.ts";
import { column } from "../../yaml/spans.ts";
import type { BlueprintHome } from "../blueprints/editor.ts";
import { customizeKey } from "./customize-key.ts";
import { customizeTargets } from "./customize-targets.ts";

const containers = new Set([
  "root",
  "package",
  "packages",
  "homeassistant",
  "customize",
  "customize_domain",
]);

export async function customizeHelp(
  { doc, offset, area }: { doc: TextDocument; offset: number; area: string },
  token: CancellationToken,
  live: BlueprintHome,
  current: () => boolean,
  hover: boolean,
) {
  if (!containers.has(area) || !workspace.isTrusted) return;
  const text = doc.getText();
  if (!area.startsWith("customize") && !text.includes("customize")) return;
  const key = customizeKey(text, offset, area);
  if (!key || (hover && (!key.colon || key.start === key.end))) return;
  const version = doc.version;
  const valid = () =>
    !token.isCancellationRequested &&
    workspace.isTrusted &&
    !doc.isClosed &&
    version === doc.version &&
    current();
  if (!valid()) return;
  const home = await live(doc);
  if (!home?.current() || !valid()) return;
  // This help is an extra from the home. Without an answer there is none.
  const entities = await home.data.entities().catch(() => undefined);
  if (!entities || !valid() || !home.current()) return;
  const targets = customizeTargets(entities, key.domain, key.existing);
  const range = rangeOf(doc, key);

  if (hover) {
    const id = text.slice(key.start, key.end).toLowerCase();
    const target = targets.find((item) => item.id === id);
    if (!target) return;
    return new Hover(
      hoverContents(
        target.entity
          ? targetCard("entity", { id }, target.entity)
          : {
              kind: "field",
              title: id,
              description: t(
                "These attributes apply to the entire domain. The connected home currently reports {0} in this domain.",
                countText(target.count, "{0} entity", "{0} entities"),
              ),
            },
        undefined,
        home.data,
      ),
      range,
    );
  }
  const quoted = /['"]/.test(text[key.start - 1] ?? "");
  const newBlock =
    !key.colon && (key.end === text.length || /[\r\n]/.test(text[key.end]));
  const indent = " ".repeat(column(text, key.start) + 2);
  return targets.map(({ id, name, entity, count }) => {
    const item = new CompletionItem(id, CompletionItemKind.Property);
    item.range = range;
    item.detail = entity
      ? [name, entity.state, entity.unit].filter(Boolean).join(" ")
      : countText(count, "{0} entity", "{0} entities");
    item.filterText = name ? id + " " + name : id;
    const literal =
      !quoted && /^(?:true|false|on|off|yes|no|null|\d.*)$/i.test(id)
        ? JSON.stringify(id)
        : id;
    item.insertText = key.colon ? literal : literal + ":";
    if (newBlock) {
      item.insertText += "\n" + indent;
      item.keepWhitespace = true;
      item.command = {
        command: "editor.action.triggerSuggest",
        title: t("Choose an attribute"),
      };
    }
    return item;
  });
}
