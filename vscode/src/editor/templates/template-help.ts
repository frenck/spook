import {
  CompletionItem,
  CompletionItemKind,
  Disposable,
  languages,
  ParameterInformation,
  Range,
  SignatureHelp,
  SignatureInformation,
  SnippetString,
} from "vscode";

import { t } from "../../i18n.ts";
import type { ResolveSource } from "../completion/source.ts";
import type { HomeData } from "../home/home-data.ts";
import { cardMarkdown } from "../hover/hover-markdown.ts";
import { visibleVariables } from "../variables/template-scope.ts";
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

type Cursor = TemplatePosition;
type Call = NonNullable<Cursor["call"]>;

function findCall(catalog: Callable[], call: Call) {
  return catalog.find((fn) => fn.kind === call.kind && fn.name === call.name);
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
      item.command = {
        command: "editor.action.triggerParameterHints",
        title: t("Show parameters"),
      };
    }
  }
  return item;
}

async function completions(data: HomeData, cursor: Cursor, text: string) {
  const { call, end } = cursor;
  const catalog = await data.functions();
  const hasParens = /^\s*\(/.test(text.slice(end, end + 50));
  const items = catalog
    .filter((fn) => fn.kind === cursor.kind)
    .map((fn) => functionItem(fn, hasParens));
  if (call?.argumentStart) {
    const owner = findCall(catalog, call);
    if (owner)
      for (const param of keywords(owner, call)) {
        const item = new CompletionItem(param.name, CompletionItemKind.Field);
        item.insertText = param.name + "=";
        item.detail = param.required
          ? t("Required parameter")
          : t("Optional parameter");
        item.sortText = (param.required ? "0" : "1") + param.name;
        item.command = {
          command: "editor.action.triggerParameterHints",
          title: t("Show parameters"),
        };
        items.push(item);
      }
  }
  return items;
}

export function registerTemplateHelp(resolve: ResolveSource) {
  // Construct rich cards only for the item VS Code actually displays.
  const cards = new WeakMap<
    CompletionItem,
    () => ReturnType<typeof cardMarkdown>
  >();
  const completion = languages.registerCompletionItemProvider(
    templateSelector,
    {
      async provideCompletionItems(doc, position, token) {
        const at = doc.offsetAt(position);
        const source = await resolve(doc, at);
        if (!source || token.isCancellationRequested || !source.current())
          return;
        const { data, text, start } = source;
        if (!text.includes("{{") && !text.includes("{%")) return;
        const cursor = templatePosition(source, at - start);
        if (
          !cursor ||
          cursor.method ||
          doc.positionAt(start + cursor.start).line !==
            doc.positionAt(start + cursor.end).line
        )
          return;
        const { path } = cursor;
        const items = cursor.quote
          ? (await argumentChoices(source, cursor).catch(() => [])).map(
              (choice) => {
                const item = new CompletionItem(
                  choice.entityPreview?.label ??
                    (choice.displayName
                      ? { label: choice.displayName, description: choice.value }
                      : choice.value),
                  choice.displayName
                    ? CompletionItemKind.Reference
                    : CompletionItemKind.Value,
                );
                const preview = choice.entityPreview;
                if (preview)
                  cards.set(item, () => cardMarkdown(preview.card()));
                else item.detail = choice.detail;
                item.insertText = choice.insert;
                item.filterText = choice.search;
                const card = choice.card;
                if (card) cards.set(item, () => cardMarkdown(card));
                return item;
              },
            )
          : path
            ? (await members(source, cursor.start, path).catch(() => [])).map(
                (member) => {
                  const item = new CompletionItem(
                    member.name,
                    CompletionItemKind.Property,
                  );
                  item.detail = member.detail;
                  cards.set(item, () => cardMarkdown(memberCard(path, member)));
                  if (member.card)
                    item.filterText = member.name + " " + member.detail;
                  return item;
                },
              )
            : data
              ? await completions(data, cursor, text).catch(() => [])
              : [];
        if (
          !cursor.path &&
          cursor.kind === "function" &&
          !cursor.quote &&
          !/^\s*\(/.test(text.slice(cursor.end, cursor.end + 50))
        ) {
          const variables = visibleVariables(source, cursor.start).filter(
            (v) => !cursor.locals?.has(v.name),
          );
          for (const [name, detail] of cursor.locals ?? [])
            variables.push({ name, detail: t(detail) });
          for (const variable of variables) {
            const item = new CompletionItem(
              variable.name,
              CompletionItemKind.Variable,
            );
            item.detail = variable.detail;
            item.sortText = "!" + variable.name;
            items.push(item);
          }
        }
        if (token.isCancellationRequested || !source.current()) return;
        const range = new Range(
          doc.positionAt(start + cursor.start),
          doc.positionAt(start + cursor.end),
        );
        for (const item of items) item.range = range;
        return items;
      },
      resolveCompletionItem(item) {
        const card = cards.get(item);
        if (card) item.documentation = card();
        return item;
      },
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
