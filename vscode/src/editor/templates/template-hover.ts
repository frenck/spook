import type { CompletionSource } from "../completion/source.ts";
import { referenceCard, type HoverCard } from "../hover/hover-card.ts";
import { variablesAt } from "../variables/variable-scope.ts";
import { argumentChoices } from "./arguments/choices.ts";
import { members, memberCard } from "./members/catalog.ts";
import { signature } from "./template-functions.ts";
import { jinjaPosition } from "./template-position.ts";

export async function templateHover(source: CompletionSource, offset: number) {
  const { text, kind, data } = source;
  const position = jinjaPosition(text, offset);
  if (!position) return;
  const { path, start, end, quote, locals } = position;
  const name = text.slice(start, end);
  if (!name) return;
  let card: HoverCard | undefined;
  if (path) {
    const choices = await members(source, start, path);
    const member = choices.find((option) => option.name === name);
    if (member) card = memberCard(path, member);
  } else if (quote) {
    const [option] = await argumentChoices(source, position, true);
    if (option)
      card = option.card ?? referenceCard("field", option.value, option);
  } else if (data) {
    if (
      position.kind === "function" &&
      (!/^\s*\(/.test(text.slice(end)) ||
        locals?.has(name) ||
        (kind &&
          variablesAt(text, start, kind).some(
            (variable) => variable.name === name,
          )))
    )
      return;
    const fn = (await data.functions()).find(
      (fn) => fn.kind === position.kind && fn.name === name,
    );
    if (fn)
      card = {
        kind: "template",
        title: signature(fn),
        value:
          fn.kind === "test"
            ? "Jinja test"
            : fn.kind === "filter"
              ? "Jinja filter"
              : "Template function",
        description: fn.description,
      };
  }
  if (card && source.current()) return { start, end, card };
}
