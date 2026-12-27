import {
  CompletionItem,
  CompletionItemKind,
  type DocumentSelector,
  languages,
  type TextDocument,
} from "vscode";

import { t } from "../../../i18n.ts";
import { localPathCompletions } from "../../blueprints/authoring.ts";
import {
  inventoryKind,
  valueCompletions,
} from "../../blueprints/value-suggestions.ts";
import { rangeOf } from "../../yaml/ranges.ts";
import type { Span } from "../../yaml/spans.ts";
import { flowContext } from "../package-scope.ts";
import { blueprintDomain } from "../paths.ts";
import { scalarText } from "../tags.ts";
import type {
  ConfigurationProjects,
  ConfigurationSource,
} from "../workspace.ts";
import { inputCard } from "./cards.ts";
import type { BlueprintHome } from "./editor.ts";
import { blueprint, type BlueprintInput } from "./inputs.ts";
import {
  includedPosition,
  localPosition,
  outsideInstances,
} from "./position.ts";
import { selectorKeyItems, selectorValueItems } from "./selector-items.ts";
import {
  inputKey,
  instancePosition,
  resolveBlueprint,
  selectorField,
} from "./usage.ts";

type Instance = Parameters<typeof resolveBlueprint>[1];
type LocalPosition = NonNullable<ReturnType<typeof localPosition>>;

function filterText(key: string, input: BlueprintInput) {
  return [key, input.name !== key && input.name, input.section]
    .filter(Boolean)
    .join(" ");
}

// In a blueprint itself: its selectors, and the inputs !input can name.
function insideBlueprint(doc: TextDocument, offset: number) {
  const text = doc.getText();
  const options = selectorValueItems(doc, text, offset, 0, "blueprint");
  if (options) return options;
  const keys = selectorKeyItems(doc, text, offset, 0, "blueprint");
  if (keys) return keys.items;

  const model = blueprint(text);
  const ref = model?.refs.find(
    ({ start, end }) =>
      start <= offset &&
      offset <= end &&
      !/[\r\n]/.test(text.slice(start, end)),
  );
  if (!model || !ref) return;
  const missingSpace = ref.start === ref.end && !/\s/.test(text[ref.start - 1]);
  return [...model.inputs].map(([name, input]) => {
    const item = new CompletionItem(name, CompletionItemKind.Variable);
    item.documentation = inputCard(name, input);
    item.detail = [input.section, input.name].filter(Boolean).join(" · ");
    item.range = rangeOf(doc, ref);
    item.insertText =
      (missingSpace ? " " : "") + scalarText(name, text[ref.start]);
    item.filterText = filterText(item.insertText, input);
    return item;
  });
}

async function inputNames(
  doc: TextDocument,
  source: ConfigurationSource,
  item: Instance,
  replaced: Span,
  used: { has(name: string): boolean },
) {
  const range = rangeOf(doc, replaced);
  const target = await resolveBlueprint(source, item);
  if (!target?.model) return;
  return [...target.model.inputs]
    .filter(([name]) => !used.has(name))
    .map(([name, input]) => {
      const item = new CompletionItem(name, CompletionItemKind.Field);
      item.range = range;
      item.insertText = inputKey(name) + ": ";
      item.filterText = filterText(name, input);
      if (input.selectorConfig)
        item.command = {
          command: "editor.action.triggerSuggest",
          title: t("Suggest blueprint input values"),
        };
      item.documentation = inputCard(name, input);
      item.detail = [
        input.required ? t("Required") : t("Optional"),
        input.section,
        input.name !== name && input.name,
      ]
        .filter(Boolean)
        .join(" · ");
      item.sortText = (input.required ? "0" : "1") + name;
      return item;
    });
}

async function inputValues(
  doc: TextDocument,
  source: ConfigurationSource,
  { item, position }: LocalPosition,
  current: () => boolean,
  live?: BlueprintHome,
) {
  if (position.kind !== "field" && position.kind !== "value") return;
  const target = await resolveBlueprint(source, item);
  if (
    !current() ||
    !target?.model ||
    target.model.problems.some((problem) => problem.kind === "duplicate")
  )
    return;
  const input = target.model.inputs.get(position.input);
  if (!input?.selectorConfig) return;

  const field = { position, input: selectorField(position.input, input) };
  const linked = inventoryKind(position, field.input)
    ? await live?.(doc)
    : undefined;
  return valueCompletions(
    doc,
    field,
    linked?.data,
    () => current() && (!linked || linked.current()),
  );
}

async function suggestions(
  doc: TextDocument,
  source: ConfigurationSource,
  offset: number,
  current: () => boolean,
  live?: BlueprintHome,
) {
  if (blueprintDomain(source.path)) return insideBlueprint(doc, offset);

  const text = doc.getText();
  const file = source.data.blueprintInputs.files.get(source.path);
  if (file) {
    const { owner } = file;
    const position = includedPosition(text, offset);
    if (position?.kind === "input") {
      const typed = { start: position.start, end: offset };
      return inputNames(doc, source, owner, typed, position.used);
    }
    return (
      position &&
      inputValues(doc, source, { item: owner, position }, current, live)
    );
  }

  if (
    !text.includes("use_blueprint") ||
    outsideInstances(doc, offset, flowContext(source))
  )
    return;
  const area = source.data.area(source.path) ?? "fragment";
  const hit = instancePosition(text, offset, area);
  if (!hit) {
    const local = localPosition(text, offset, area);
    return local && inputValues(doc, source, local, current, live);
  }
  if (hit.kind === "input") {
    const typed = { start: hit.start, end: offset };
    return inputNames(doc, source, hit.item, typed, hit.item.inputs);
  }
  const domain = hit.item.domain ?? source.data.domain(source.path);
  if (!domain) return;
  // A folder that cannot be read has nothing to suggest.
  const paths = await source.data.blueprints(domain).catch(() => []);
  if (current()) return localPathCompletions(doc, hit, paths, domain);
}

export function blueprintCompletion(
  selector: DocumentSelector,
  projects: ConfigurationProjects,
  live?: BlueprintHome,
) {
  return languages.registerCompletionItemProvider(
    selector,
    {
      async provideCompletionItems(doc, position, token) {
        const line = doc.lineAt(position).text;
        if (
          !line.includes("!input") &&
          !/^ *(?:- +|[\w-]*$|(?:["']|[\w-]+:))/.test(line)
        )
          return;
        if (token.isCancellationRequested) return;
        const version = doc.version;
        const source = await projects.get(doc);
        if (!source) return;
        const current = () =>
          version === doc.version &&
          source.current() &&
          !token.isCancellationRequested;
        if (!current()) return;
        const items = await suggestions(
          doc,
          source,
          doc.offsetAt(position),
          current,
          live,
        );
        if (current()) return items;
      },
    },
    " ",
    "/",
    ".",
    '"',
    "'",
  );
}
