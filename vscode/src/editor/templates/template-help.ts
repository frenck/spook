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
  type TextDocument,
} from "vscode";
import type { DocumentKind } from "../drafts/draft.ts";
import { variablesAt } from "../variables/variable-scope.ts";
import type { HomeData } from "../home/home-data.ts";
import { jinjaPosition } from "./template-position.ts";
import {
  activeParameter,
  argumentValues,
  keywords,
  parameterLabel,
  signature,
  type Callable,
} from "./template-functions.ts";

type Cursor = NonNullable<ReturnType<typeof jinjaPosition>>;
type Call = NonNullable<Cursor["call"]>;

function findCall(catalog: Callable[], call: Call) {
  return catalog.find((fn) => fn.kind === call.kind && fn.name === call.name);
}

function functionItem(fn: Callable, hasParens: boolean) {
  const item = new CompletionItem(fn.name, CompletionItemKind.Function);
  item.detail = signature(fn);
  item.documentation = fn.description;
  const needsCall =
    fn.kind === "function" || fn.parameters?.some((p) => p.required);
  if (!hasParens && needsCall) {
    if (fn.parameters?.length === 0) item.insertText = fn.name + "()";
    else {
      item.insertText = new SnippetString(fn.name + "($0)");
      item.command = {
        command: "editor.action.triggerParameterHints",
        title: "Show parameters",
      };
    }
  }
  return item;
}

async function completions(data: HomeData, cursor: Cursor, text: string) {
  const { call, end, quote } = cursor;
  if (quote) {
    if (
      !call ||
      call.kind !== "function" ||
      !call.firstArgument ||
      (call.keyword
        ? !["name", "state"].includes(call.keyword)
        : call.index !== 1) ||
      !["state_attr", "is_state_attr", "is_state"].includes(call.name)
    )
      return [];
    const entity = (await data.entities()).find(
      (entry) => entry.id === call.firstArgument,
    );
    if (!entity) return [];
    return argumentValues(entity, call.name).map(
      (name) => new CompletionItem(name, CompletionItemKind.Value),
    );
  }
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
          ? "Required parameter"
          : "Optional parameter";
        item.sortText = (param.required ? "0" : "1") + param.name;
        item.command = {
          command: "editor.action.triggerParameterHints",
          title: "Show parameters",
        };
        items.push(item);
      }
  }
  return items;
}

export function registerTemplateHelp(
  dataFor: (doc: TextDocument) => HomeData | undefined,
  kindFor: (doc: TextDocument) => DocumentKind | undefined,
) {
  const selector = { scheme: "spook" };
  const completion = languages.registerCompletionItemProvider(
    selector,
    {
      async provideCompletionItems(doc, position, token) {
        const data = dataFor(doc);
        const kind = kindFor(doc);
        if (!kind) return;
        const text = doc.getText();
        if (!text.includes("{{") && !text.includes("{%")) return;
        const cursor = jinjaPosition(text, doc.offsetAt(position));
        if (
          !cursor ||
          doc.positionAt(cursor.start).line !== doc.positionAt(cursor.end).line
        )
          return;
        const version = doc.version;
        const items = data
          ? await completions(data, cursor, text).catch(() => [])
          : [];
        if (
          cursor.kind === "function" &&
          !cursor.quote &&
          !/^\s*\(/.test(text.slice(cursor.end, cursor.end + 50))
        ) {
          for (const variable of variablesAt(text, cursor.start, kind)) {
            const item = new CompletionItem(
              variable.name,
              CompletionItemKind.Variable,
            );
            item.detail = variable.detail;
            item.sortText = "!" + variable.name;
            items.push(item);
          }
        }
        if (
          token.isCancellationRequested ||
          dataFor(doc) !== data ||
          doc.version !== version
        )
          return;
        const range = new Range(
          doc.positionAt(cursor.start),
          doc.positionAt(cursor.end),
        );
        for (const item of items) item.range = range;
        return items;
      },
    },
    "{",
    "|",
    " ",
    "(",
    "'",
    '"',
    ",",
  );
  const help = languages.registerSignatureHelpProvider(
    selector,
    {
      async provideSignatureHelp(doc, position, token) {
        const data = dataFor(doc);
        if (!data) return;
        const call = jinjaPosition(doc.getText(), doc.offsetAt(position))?.call;
        if (!call) return;
        const version = doc.version;
        const fn = findCall(await data.functions().catch(() => []), call);
        if (
          !fn?.parameters ||
          token.isCancellationRequested ||
          dataFor(doc) !== data ||
          doc.version !== version
        )
          return;
        const info = new SignatureInformation(signature(fn), fn.description);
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
