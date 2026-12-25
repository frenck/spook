import type { parseDocument } from "yaml";

import type { CompletionSource } from "../completion/source.ts";
import { type HoverCard, referenceCard } from "../hover/hover-card.ts";
import {
  templateBinding,
  visibleVariables,
} from "../variables/template-scope.ts";
import { argumentChoices } from "./arguments/choices.ts";
import { helperCard, methodCard } from "./documentation/helpers.ts";
import { memberCard, members } from "./members/catalog.ts";
import { templatePosition } from "./source.ts";
import { jinjaPosition } from "./template-position.ts";

export async function templateHover(
  source: CompletionSource,
  offset: number,
  document?: ReturnType<typeof parseDocument>,
) {
  const { text, data } = source;
  const position = source.jinja
    ? templatePosition(source, offset)
    : jinjaPosition(text, offset, document);
  if (!position) return;
  const { path, start, end, quote, locals } = position;
  const name = text.slice(start, end);
  if (!name) return;
  let card: HoverCard | undefined;
  if (position.method) card = methodCard(name);
  else if (path) {
    const choices = await members(source, start, path);
    const member = choices.find((option) => option.name === name);
    if (member) card = memberCard(path, member);
  } else if (quote) {
    const [option] = await argumentChoices(source, position, true);
    if (option)
      card = option.card ?? referenceCard("field", option.value, option);
  } else {
    const binding = templateBinding(source, offset);
    if (binding && source.current())
      return {
        start,
        end,
        card: {
          kind: "variable" as const,
          title: name,
          value: binding.detail,
          ...(binding.description && { description: binding.description }),
        },
      };
    if (
      position.kind === "function" &&
      (!/^\s*\(/.test(text.slice(end)) ||
        locals?.has(name) ||
        visibleVariables(source, start).some((v) => v.name === name))
    )
      return;
    const catalog = await data?.functions().catch(() => []);
    const fn = catalog?.find(
      (fn) => fn.kind === position.kind && fn.name === name,
    );
    if (fn || !catalog?.length)
      card = helperCard(fn ?? { kind: position.kind, name, parameters: null });
  }
  if (card && source.current()) return { start, end, card };
}
