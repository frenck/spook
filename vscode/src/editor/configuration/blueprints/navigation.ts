import {
  type DocumentSelector,
  languages,
  Location,
  Position,
  type TextDocument,
  type Uri,
  workspace,
} from "vscode";

import { rangeOf } from "../../yaml/ranges.ts";
import type { Span } from "../../yaml/spans.ts";
import { blueprintDomain } from "../paths.ts";
import { projectLocation } from "../project-location.ts";
import {
  type ConfigurationProjects,
  type ConfigurationSource,
  projectUri,
} from "../workspace.ts";
import { blueprint, includedInputs } from "./inputs.ts";
import { instanceReferences, resolveBlueprint } from "./usage.ts";

// The blueprint or the input that the text at this place names.
export async function blueprintAt(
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

async function definitionDocument(doc: TextDocument, uri: Uri) {
  if (doc.uri.toString() === uri.toString()) return doc;
  try {
    return await workspace.openTextDocument(uri);
  } catch {
    // The file can be gone since the project was read.
    return;
  }
}

export function blueprintReferences(
  selector: DocumentSelector,
  projects: ConfigurationProjects,
) {
  return languages.registerReferenceProvider(selector, {
    async provideReferences(doc, position, options, token) {
      const source = await projects.get(doc);
      if (!source || token.isCancellationRequested) return;
      const hit = await blueprintAt(doc, source, doc.offsetAt(position));
      if (!hit || !source.current() || token.isCancellationRequested) return;
      const result = instanceReferences(source.data, hit.path, hit.name).map(
        (place) => projectLocation(source.folder, place),
      );
      const uri = projectUri(source.folder, hit.path);
      if (!hit.input) {
        if (options.includeDeclaration)
          result.push(new Location(uri, new Position(0, 0)));
        return result;
      }
      const target = await definitionDocument(doc, uri);
      if (!target || !source.current() || token.isCancellationRequested) return;
      if (options.includeDeclaration)
        result.push(new Location(uri, rangeOf(target, hit.input)));
      for (const ref of blueprint(target.getText())?.refs ?? [])
        if (ref.name === hit.name)
          result.push(new Location(uri, rangeOf(target, ref)));
      return result;
    },
  });
}

export function blueprintDefinitions(
  selector: DocumentSelector,
  projects: ConfigurationProjects,
) {
  return languages.registerDefinitionProvider(selector, {
    async provideDefinition(doc, position) {
      const source = await projects.get(doc);
      if (!source) return;
      const hit = await blueprintAt(doc, source, doc.offsetAt(position));
      if (!hit || !source.current()) return;
      const uri = projectUri(source.folder, hit.path);
      if (!hit.input) return new Location(uri, new Position(0, 0));
      const target = await definitionDocument(doc, uri);
      if (target && source.current())
        return new Location(uri, rangeOf(target, hit.input));
    },
  });
}
