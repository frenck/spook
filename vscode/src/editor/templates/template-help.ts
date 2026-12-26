import {
  CompletionItem,
  CompletionItemKind,
  Disposable,
  languages,
  ParameterInformation,
  SignatureHelp,
  SignatureInformation,
  SnippetString,
} from "vscode";

import { t } from "../../i18n.ts";
import { noSuggestions } from "../completion/no-suggestions.ts";
import { attachCard, showCard } from "../completion/render-suggestions.ts";
import type { CompletionSource, ResolveSource } from "../completion/source.ts";
import type { HomeData } from "../home/home-data.ts";
import { visibleVariables } from "../variables/template-scope.ts";
import { rangeOf } from "../yaml/ranges.ts";
import { argumentChoices } from "./arguments/choices.ts";
import { helperCard } from "./documentation/helpers.ts";
import { memberCard, members } from "./members/catalog.ts";
import { templatePosition, templateSelector } from "./source.ts";
import {
  activeParameter,
  type Callable,
  keywords,
  parameterLabel,
  signature,
} from "./template-functions.ts";
import type { TemplatePosition } from "./template-position.ts";

type Call = NonNullable<TemplatePosition["call"]>;

function findCall(catalog: Callable[], call: Call) {
  return catalog.find((fn) => fn.kind === call.kind && fn.name === call.name);
}

function showParameters() {
  return {
    command: "editor.action.triggerParameterHints",
    title: t("Show parameters"),
  };
}

// There can be a lot of text after the cursor, and only the start matters.
function opensParenthesis(text: string, end: number) {
  return /^\s*\(/.test(text.slice(end, end + 50));
}

function functionItem(fn: Callable, hasParens: boolean) {
  const item = new CompletionItem(fn.name, CompletionItemKind.Function);
  item.detail = signature(fn);
  item.documentation = helperCard(fn)?.description;
  const needsCall =
    fn.kind === "function" || fn.parameters?.some((p) => p.required);
  if (!hasParens && needsCall) {
    if (fn.parameters?.length === 0) item.insertText = fn.name + "()";
    else {
      item.insertText = new SnippetString(fn.name + "($0)");
      item.command = showParameters();
    }
  }
  return item;
}

async function functionItems(
  data: HomeData,
  { call, end, kind }: TemplatePosition,
  text: string,
) {
  const catalog = await data.functions();
  const hasParens = opensParenthesis(text, end);
  const items = catalog
    .filter((fn) => fn.kind === kind)
    .map((fn) => functionItem(fn, hasParens));

  const owner = call?.argumentStart && findCall(catalog, call);
  if (!owner) return items;
  for (const param of keywords(owner, call)) {
    const item = new CompletionItem(param.name, CompletionItemKind.Field);
    item.insertText = param.name + "=";
    item.detail = param.required
      ? t("Required parameter")
      : t("Optional parameter");
    item.sortText = (param.required ? "0" : "1") + param.name;
    item.command = showParameters();
    items.push(item);
  }
  return items;
}

async function argumentItems(
  source: CompletionSource,
  cursor: TemplatePosition,
) {
  const choices = await argumentChoices(source, cursor).catch(noSuggestions);
  return choices.map((choice) => {
    const { value, displayName, entityPreview, card } = choice;
    const named = displayName
      ? { label: displayName, description: value }
      : value;
    const item = new CompletionItem(
      entityPreview?.label ?? named,
      displayName ? CompletionItemKind.Reference : CompletionItemKind.Value,
    );
    if (entityPreview) attachCard(item, () => entityPreview.card());
    else item.detail = choice.detail;
    if (card) attachCard(item, () => card);
    item.insertText = choice.insert;
    item.filterText = choice.search;
    return item;
  });
}

async function memberItems(
  source: CompletionSource,
  start: number,
  path: string[],
) {
  const found = await members(source, start, path).catch(noSuggestions);
  return found.map((member) => {
    const item = new CompletionItem(member.name, CompletionItemKind.Property);
    item.detail = member.detail;
    attachCard(item, () => memberCard(path, member));
    if (member.card) item.filterText = member.name + " " + member.detail;
    return item;
  });
}

function variableItems(source: CompletionSource, cursor: TemplatePosition) {
  const { start, end, kind, locals } = cursor;
  if (kind !== "function" || opensParenthesis(source.text, end)) return [];
  const variables = visibleVariables(source, start).filter(
    ({ name }) => !locals?.has(name),
  );
  for (const [name, detail] of locals ?? [])
    variables.push({ name, detail: t(detail) });
  return variables.map(({ name, detail }) => {
    const item = new CompletionItem(name, CompletionItemKind.Variable);
    item.detail = detail;
    item.sortText = "!" + name;
    return item;
  });
}

async function itemsAt(source: CompletionSource, cursor: TemplatePosition) {
  const { data, text } = source;
  if (cursor.quote) return argumentItems(source, cursor);
  if (cursor.path) return memberItems(source, cursor.start, cursor.path);
  const functions = data
    ? await functionItems(data, cursor, text).catch(noSuggestions)
    : [];
  return [...functions, ...variableItems(source, cursor)];
}

export function registerTemplateHelp(resolve: ResolveSource) {
  const completion = languages.registerCompletionItemProvider(
    templateSelector,
    {
      async provideCompletionItems(doc, position, token) {
        const at = doc.offsetAt(position);
        const source = await resolve(doc, at);
        if (!source || token.isCancellationRequested || !source.current())
          return;
        const { text, start } = source;
        if (!text.includes("{{") && !text.includes("{%")) return;
        const cursor = templatePosition(source, at - start);
        if (!cursor || cursor.method) return;
        const range = rangeOf(doc, cursor, start);
        if (range.start.line !== range.end.line) return;

        const items = await itemsAt(source, cursor);
        if (token.isCancellationRequested || !source.current()) return;
        for (const item of items) item.range = range;
        return items;
      },
      resolveCompletionItem: showCard,
    },
    ".",
    "{",
    "|",
    " ",
    "(",
    "'",
    '"',
    ",",
  );
  const help = languages.registerSignatureHelpProvider(
    templateSelector,
    {
      async provideSignatureHelp(doc, position, token) {
        const at = doc.offsetAt(position);
        const source = await resolve(doc, at);
        if (!source?.data || token.isCancellationRequested || !source.current())
          return;
        const { data, start } = source;
        const call = templatePosition(source, at - start)?.call;
        if (!call) return;
        const fn = findCall(await data.functions().catch(() => []), call);
        if (
          !fn?.parameters ||
          token.isCancellationRequested ||
          !source.current()
        )
          return;
        const info = new SignatureInformation(
          signature(fn),
          helperCard(fn)?.description,
        );
        let offset = fn.name.length + 1;
        for (const parameter of fn.parameters) {
          const label = parameterLabel(parameter);
          const start = info.label.indexOf(label, offset);
          offset = start + label.length;
          info.parameters.push(new ParameterInformation([start, offset]));
        }
        const result = new SignatureHelp();
        result.signatures = [info];
        result.activeSignature = 0;
        result.activeParameter = Math.max(0, activeParameter(fn, call));
        return result;
      },
    },
    { triggerCharacters: ["(", ",", "="], retriggerCharacters: [")"] },
  );
  return Disposable.from(completion, help);
}
