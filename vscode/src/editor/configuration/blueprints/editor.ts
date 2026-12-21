import { t } from "../../../i18n.ts";
import { display } from "../../explore/inspection/attributes.ts";
import { selectorCard, selectorValueItems } from "./selector-items.ts";
import { selectorHelp } from "./selector-help.ts";
import { selectorValues } from "./selector-values.ts";
import { selectorProblems } from "./selector-problems.ts";
import { selectorPosition } from "./selector-position.ts";
import { inputHover } from "./input-hover.ts";
import {
  CodeAction,
  CodeActionKind,
  CodeActionTriggerKind,
  SnippetTextEdit,
  SnippetString,
  WorkspaceEdit,
  CompletionItem,
  CompletionItemKind,
  Diagnostic,
  DiagnosticSeverity,
  Hover,
  languages,
  Location,
  MarkdownString,
  Position,
  Range,
  workspace,
  type ExtensionContext,
  type TextDocument,
  type DocumentSelector,
  type Uri,
} from "vscode";
import {
  projectUri,
  type ConfigurationSource,
  type configurationProjects,
} from "../workspace.ts";
import {
  inventoryKind,
  valueCompletions,
  localPathCompletions,
} from "../../blueprints/authoring.ts";
import type { HomeData } from "../../home/home-data.ts";
import { localPosition, includedPosition } from "./position.ts";
import { blueprintDomain } from "../paths.ts";
import { scalarText } from "../tags.ts";
import {
  blueprint,
  includedInputs,
  type Blueprint,
  type BlueprintInput,
} from "./inputs.ts";
import {
  selectorField,
  inputKey,
  requiredInputs,
  instanceReferences,
  blueprintProblems,
  instancePosition,
  resolveBlueprint,
} from "./usage.ts";

export type BlueprintHome = (
  doc: TextDocument,
) => Promise<{ data: HomeData; current: () => boolean } | undefined>;
type Span = { start: number; end: number };
function range(doc: TextDocument, span: Span) {
  return new Range(doc.positionAt(span.start), doc.positionAt(span.end));
}

function filterText(key: string, input: BlueprintInput) {
  return [key, input.name !== key && input.name, input.section]
    .filter(Boolean)
    .join(" ");
}

function card(name: string, input: BlueprintInput) {
  const body = new MarkdownString(
    "$(symbol-parameter) **" + t("Blueprint input") + "**\n\n",
    true,
  );
  body.appendText(input.name === name ? name : input.name + " · " + name);
  body.appendMarkdown("\n\n$(settings-gear) ");
  body.appendText(
    [
      input.selector,
      input.section,
      input.required ? t("Required") : t("Optional"),
    ]
      .filter(Boolean)
      .join(" · "),
  );
  if (input.description) {
    body.appendMarkdown("\n\n");
    body.appendText(input.description.slice(0, 400));
  }
  return body;
}

function pathCard(path: string, model: Blueprint) {
  const body = new MarkdownString(
    "$(file-code) **" + t("Blueprint") + "**",
    true,
  );
  if (model.name)
    body.appendMarkdown("  ·  ").appendText(model.name.slice(0, 120));
  body.appendMarkdown("\n\n").appendText(path);
  if (model.description)
    body.appendMarkdown("\n\n").appendText(model.description.slice(0, 400));
  return body;
}

export async function blueprintDiagnostics(
  doc: TextDocument,
  source: ConfigurationSource,
) {
  const issues = await blueprintProblems(source, doc.getText());
  if (!source.current()) return [];
  const diagnostics = issues.map((issue) => {
    const diagnostic = new Diagnostic(
      range(doc, issue),
      issue.message,
      issue.kind === "unused"
        ? DiagnosticSeverity.Hint
        : DiagnosticSeverity.Warning,
    );
    if (issue.kind === "missing") diagnostic.code = "missing-blueprint-input";
    else if ("code" in issue && typeof issue.code === "string")
      diagnostic.code = issue.code;
    return diagnostic;
  });
  if (blueprintDomain(source.path))
    for (const issue of selectorProblems(doc.getText())) {
      const diagnostic = new Diagnostic(
        range(doc, issue),
        issue.message,
        issue.uncertain ? DiagnosticSeverity.Warning : DiagnosticSeverity.Error,
      );
      diagnostic.code = issue.code;
      diagnostics.push(diagnostic);
    }
  return diagnostics;
}

async function at(
  doc: TextDocument,
  source: ConfigurationSource,
  offset: number,
) {
  const contains = (s: Span) => s.start <= offset && offset <= s.end;
  if (blueprintDomain(source.path)) {
    const model = blueprint(doc.getText());
    if (!model) return;
    const ref = model.refs.find(contains);
    const name =
      ref?.name ?? [...model.inputs].find(([, input]) => contains(input))?.[0];
    const input = name && model.inputs.get(name);
    if (name && input)
      return { name, input, path: source.path, span: ref ?? input };
    return;
  }
  const file = source.data.blueprintInputs.files.get(source.path);
  if (file) {
    const field = [...(file.keys ?? includedInputs(doc.getText()) ?? [])].find(
      ([, span]) => contains(span),
    );
    if (!field) return;
    const [name, span] = field;
    const target = await resolveBlueprint(source, file.owner);
    const input = target?.model?.inputs.get(name);
    if (target && input && source.current())
      return { name, span, input, path: target.path };
    return;
  }
  for (const item of source.data.instanceIndex(source.path)?.items ?? []) {
    const field = [...item.inputs].find(([, span]) => contains(span));
    if (!field && !contains(item)) continue;
    const target = await resolveBlueprint(source, item);
    if (!target?.model || !source.current()) return;
    if (!field) return { path: target.path, model: target.model, span: item };
    const [name, span] = field;
    const input = target.model.inputs.get(name);
    if (input) return { name, input, path: target.path, span };
  }
}

async function suggestions(
  doc: TextDocument,
  source: ConfigurationSource,
  offset: number,
  current: () => boolean,
  live?: BlueprintHome,
) {
  const text = doc.getText();
  if (blueprintDomain(source.path)) {
    const options = selectorValueItems(doc, text, offset, 0, "blueprint");
    if (options) return options;
    const key = selectorPosition(text, offset);
    if (key) {
      if (!key.selector && key.existing.length) return [];
      const colon = /^ *:/.test(text.slice(key.end));
      return selectorHelp(key.selector)
        .filter((field) => !field.legacy && !key.existing.includes(field.name))
        .map((field) => {
          const item = new CompletionItem(field.name, CompletionItemKind.Field);
          item.range = range(doc, key);
          item.insertText =
            field.name + (colon ? "" : key.selector ? ": " : ":");
          item.detail = field.required
            ? t("Required · {0}", field.description)
            : field.description;
          item.sortText = (field.required ? "0" : "1") + field.name;
          if (
            !colon &&
            key.selector &&
            selectorValues(key.selector, field.name).length
          )
            item.command = {
              command: "editor.action.triggerSuggest",
              title: t("Suggest selector values"),
            };
          item.documentation = selectorCard(field, key.selector);
          return item;
        });
    }
    const model = blueprint(text);
    const ref = model?.refs.find(
      (r) =>
        r.start <= offset &&
        offset <= r.end &&
        !/[\r\n]/.test(text.slice(r.start, r.end)),
    );
    if (!model || !ref) return;
    return [...model.inputs].map(([name, input]) => {
      const item = new CompletionItem(name, CompletionItemKind.Variable);
      item.documentation = card(name, input);
      item.detail = [input.section, input.name].filter(Boolean).join(" · ");
      item.range = range(doc, ref);
      const missingSpace =
        ref.start === ref.end && !/\s/.test(text[ref.start - 1]);
      item.insertText =
        (missingSpace ? " " : "") + scalarText(name, text[ref.start]);
      item.filterText = filterText(item.insertText, input);
      return item;
    });
  }
  const file = source.data.blueprintInputs.files.get(source.path);
  if (!file && !text.includes("use_blueprint")) return;
  const included = file && includedPosition(text, offset);
  if (file && !included) return;
  const area = source.data.area(source.path) ?? "fragment";
  const hit = file
    ? included?.kind === "input"
      ? { kind: "input" as const, item: file.owner, start: included.start }
      : undefined
    : instancePosition(text, offset, area);
  if (!hit) {
    const local =
      file && included
        ? { item: file.owner, position: included }
        : localPosition(text, offset, area);
    if (!local) return;
    const { item, position } = local;
    if (position.kind !== "field" && position.kind !== "value") return;
    const target = await resolveBlueprint(source, item);
    if (
      !current() ||
      !target?.model ||
      target.model.problems.some((p) => p.kind === "duplicate")
    )
      return;
    const input = target.model.inputs.get(position.input);
    if (!input?.selectorConfig) return;
    const field = selectorField(position.input, input);
    const linked = inventoryKind(position, field)
      ? await live?.(doc)
      : undefined;
    return valueCompletions(
      doc,
      position,
      field,
      linked?.data,
      () => current() && (!linked || linked.current()),
    );
  }
  if (hit.kind === "path") {
    const domain = hit.item.domain ?? source.data.domain(source.path);
    if (!domain) return;
    const paths = await source.data.blueprints(domain).catch(() => []);
    if (current()) return localPathCompletions(doc, hit, paths, domain);
    return;
  }
  const replace = new Range(doc.positionAt(hit.start), doc.positionAt(offset));
  const target = await resolveBlueprint(source, hit.item);
  if (!target?.model) return;
  const used = included?.kind === "input" ? included.used : hit.item.inputs;
  return [...target.model.inputs]
    .filter(([name]) => !used.has(name))
    .map(([name, input]) => {
      const item = new CompletionItem(name, CompletionItemKind.Field);
      item.range = replace;
      item.insertText = inputKey(name) + ": ";
      item.filterText = filterText(name, input);
      if (input.selectorConfig)
        item.command = {
          command: "editor.action.triggerSuggest",
          title: t("Suggest blueprint input values"),
        };
      item.documentation = card(name, input);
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

async function definitionDocument(doc: TextDocument, uri: Uri) {
  if (doc.uri.toString() === uri.toString()) return doc;
  try {
    return await workspace.openTextDocument(uri);
  } catch {
    return;
  }
}

export function registerBlueprints(
  context: ExtensionContext,
  selector: DocumentSelector,
  projects: ReturnType<typeof configurationProjects>,
  live?: BlueprintHome,
) {
  context.subscriptions.push(
    languages.registerCodeActionsProvider(
      selector,
      {
        async provideCodeActions(doc, _range, request, token) {
          const selectors = request.diagnostics.filter(
            (d) => d.source === "Spook" && d.code === "blueprint.selector",
          );
          if (selectors.length) {
            const version = doc.version;
            const source = await projects.get(doc);
            if (
              !source?.current() ||
              doc.version !== version ||
              token.isCancellationRequested ||
              !blueprintDomain(source.path)
            )
              return;
            const fixes: CodeAction[] = [];
            const reviews: CodeAction[] = [];
            for (const problem of selectorProblems(doc.getText())) {
              if (!problem.replacements?.length) continue;
              const span = range(doc, problem);
              const diagnostic = selectors.find((item) =>
                item.range.isEqual(span),
              );
              if (!diagnostic) continue;
              const before = display(doc.getText(span));
              for (const replacement of problem.replacements) {
                const fix = new CodeAction(
                  t("Replace “{0}” with “{1}”", before, replacement),
                  CodeActionKind.QuickFix,
                );
                fix.diagnostics = [diagnostic];
                fix.edit = new WorkspaceEdit();
                fix.edit.replace(doc.uri, span, replacement);
                fixes.push(fix);

                if (request.triggerKind !== CodeActionTriggerKind.Invoke)
                  continue;
                const review = new CodeAction(
                  t("Review “{0}” → “{1}”…", before, replacement),
                  CodeActionKind.QuickFix,
                );
                review.diagnostics = [diagnostic];
                review.edit = new WorkspaceEdit();
                review.edit.replace(doc.uri, span, replacement, {
                  label: `${before} → ${replacement}`,
                  needsConfirmation: true,
                });
                reviews.push(review);
              }
            }
            return [...fixes, ...reviews];
          }
          const issues = request.diagnostics.filter(
            (d) => d.source === "Spook" && d.code === "missing-blueprint-input",
          );
          if (!issues.length) return;
          const version = doc.version;
          const source = await projects.get(doc);
          const current = () =>
            source?.current() &&
            !token.isCancellationRequested &&
            !doc.isClosed &&
            version === doc.version;
          if (!source || !current()) return;
          const item = source.data
            .instanceIndex(source.path)
            ?.items.find((i) =>
              range(doc, i.missingInputSpan).isEqual(issues[0].range),
            );
          if (!item || item.inputInclude !== undefined) return;
          const target = await resolveBlueprint(source, item);
          if (!current() || !target?.model) return;
          const plan = requiredInputs(
            doc.getText(),
            item,
            target.model,
            source.data.area(source.path),
          );
          if (!plan) return;
          const snippet = new SnippetString().appendText(plan.prefix);
          for (const field of plan.fields)
            snippet.appendText(field).appendTabstop();
          const edit = SnippetTextEdit.insert(
            doc.positionAt(plan.offset),
            snippet,
          );
          edit.keepWhitespace = true;
          const action = new CodeAction(
            t(
              "Insert required blueprint inputs · {0}",
              display(plan.names.join(", ")),
            ),
            CodeActionKind.QuickFix,
          );
          action.diagnostics = issues.filter((d) =>
            d.range.isEqual(issues[0].range),
          );
          action.edit = new WorkspaceEdit();
          action.edit.set(doc.uri, [edit]);
          if (request.triggerKind !== CodeActionTriggerKind.Invoke)
            return [action];
          // A reviewed workspace edit inserts the same YAML without snippet tab stops.
          const review = new CodeAction(
            t("Review missing blueprint inputs…"),
            CodeActionKind.QuickFix,
          );
          review.diagnostics = action.diagnostics;
          review.edit = new WorkspaceEdit();
          review.edit.insert(
            doc.uri,
            doc.positionAt(plan.offset),
            plan.prefix + plan.fields.join(""),
            { label: action.title, needsConfirmation: true },
          );
          return [action, review];
        },
      },
      { providedCodeActionKinds: [CodeActionKind.QuickFix] },
    ),
    languages.registerReferenceProvider(selector, {
      async provideReferences(doc, position, options, token) {
        const source = await projects.get(doc);
        if (!source || token.isCancellationRequested) return;
        const hit = await at(doc, source, doc.offsetAt(position));
        if (!hit || !source.current() || token.isCancellationRequested) return;
        const result = instanceReferences(source.data, hit.path, hit.name).map(
          ({ path, start, end }) =>
            new Location(
              projectUri(source.folder, path),
              new Range(
                start.line - 1,
                start.col - 1,
                end.line - 1,
                end.col - 1,
              ),
            ),
        );
        const uri = projectUri(source.folder, hit.path);
        if (!hit.input) {
          if (options.includeDeclaration)
            result.push(new Location(uri, new Position(0, 0)));
          return result;
        }
        const target = await definitionDocument(doc, uri);
        if (!target || !source.current() || token.isCancellationRequested)
          return;
        if (options.includeDeclaration)
          result.push(new Location(uri, range(target, hit.input)));
        for (const ref of blueprint(target.getText())?.refs ?? [])
          if (ref.name === hit.name)
            result.push(new Location(uri, range(target, ref)));
        return result;
      },
    }),
    languages.registerDefinitionProvider(selector, {
      async provideDefinition(doc, position) {
        const source = await projects.get(doc);
        if (!source) return;
        const hit = await at(doc, source, doc.offsetAt(position));
        if (!hit || !source.current()) return;
        const uri = projectUri(source.folder, hit.path);
        if (!hit.input) return new Location(uri, new Position(0, 0));
        const target = await definitionDocument(doc, uri);
        if (target && source.current())
          return new Location(uri, range(target, hit.input));
      },
    }),
    languages.registerHoverProvider(selector, {
      async provideHover(doc, position, token) {
        const version = doc.version;
        const source = await projects.get(doc);
        if (!source) return;
        const current = () =>
          source.current() &&
          doc.version === version &&
          !token?.isCancellationRequested;
        if (!current()) return;
        if (blueprintDomain(source.path)) {
          const key = selectorPosition(doc.getText(), doc.offsetAt(position));
          if (key?.word) {
            const field = selectorHelp(key.selector).find(
              (item) => item.name === key.word,
            );
            if (field)
              return new Hover(
                selectorCard(field, key.selector),
                range(doc, key),
              );
          }
        }
        const hit = await at(doc, source, doc.offsetAt(position));
        if (!current()) return;
        if (!hit)
          return live
            ? inputHover(doc, position, source, live, current).catch(
                () => undefined,
              )
            : undefined;
        const body = hit.input
          ? card(hit.name, hit.input)
          : pathCard(hit.path, hit.model);
        return new Hover(body, range(doc, hit.span));
      },
    }),
    languages.registerCompletionItemProvider(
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
    ),
  );
}
