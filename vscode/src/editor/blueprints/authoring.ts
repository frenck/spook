import {
  type CancellationToken,
  Disposable,
  Hover,
  languages,
  Range,
  type TextDocument,
} from "vscode";

import { t } from "../../i18n.ts";
import type { ResolveSource } from "../completion/source.ts";
import { inputKey } from "../configuration/blueprints/usage.ts";
import { scalarText } from "../configuration/tags.ts";
import type { Entity } from "../home/entities.ts";
import {
  blueprintCard,
  blueprintHover,
  blueprintMarkdown,
  inputCard,
} from "./cards.ts";
import { blueprintKind, type InstalledBlueprint } from "./catalog.ts";
import type { renderInputTarget } from "./input-hover.ts";
import { inputTarget } from "./input-target.ts";
import { installedBlueprints } from "./instance.ts";
import type { PathPosition } from "./paths.ts";
import { type BlueprintPosition, blueprintPosition } from "./position.ts";
import {
  type BlueprintSuggestion,
  suggestionItems,
} from "./suggestion-items.ts";
import {
  type Registry,
  valueCompletions,
  valueSuggestions,
} from "./value-suggestions.ts";

// Keep full-path search alongside one level of folder navigation. Only
// suggest directories that lead to a blueprint in this domain's catalog.
function pathSuggestions(
  position: PathPosition,
  paths: Iterable<string>,
  metadata: (path: string) => Pick<BlueprintSuggestion, "detail" | "card">,
): BlueprintSuggestion[] {
  const { directory, quote } = position;
  const folders = new Set<string>();
  const suggestions: BlueprintSuggestion[] = [];
  for (const path of paths) {
    if (!path.startsWith(directory) || /[\\:{}\p{Cc}\p{Cf}]/u.test(path))
      continue;
    const label = path.slice(directory.length);
    const slash = label.indexOf("/");
    if (slash >= 0) folders.add(label.slice(0, slash + 1));
    suggestions.push({
      label,
      kind: "blueprint",
      insertText: scalarText(path, quote),
      filterText: quote ? undefined : path,
      sortText: "1" + label,
      ...metadata(path),
    });
  }
  for (const label of folders)
    suggestions.push({
      label,
      kind: "folder",
      insertText: scalarText(directory + label, quote),
      filterText: quote ? undefined : directory + label,
      sortText: "0" + label,
      detail: t("Browse blueprints"),
    });
  return suggestions;
}

export function blueprintSuggestions(
  position: BlueprintPosition,
  installed: Map<string, InstalledBlueprint>,
  entities: Entity[] = [],
  registry?: Registry,
): BlueprintSuggestion[] {
  if (position.kind === "path")
    return pathSuggestions(position, installed.keys(), (path) => {
      const item = installed.get(path)!;
      return { detail: item.name, card: blueprintCard(item) };
    });

  const target = installed.get(position.path);
  if (!target) return [];
  if (position.kind === "input")
    return target.inputs
      .filter((input) => !input.hidden && !position.used.has(input.id))
      .map((input) => ({
        label: input.id,
        kind: "input",
        insertText:
          (position.expansion?.prefix ?? "") + inputKey(input.id) + ": ",
        ...(position.expansion && {
          filterText: position.expansion.filter + input.id,
        }),
        detail: input.required ? t("Required") : t("Optional"),
        card: inputCard(input),
        sortText: (input.required ? "0" : "1") + input.id,
      }));

  const input = target.inputs.find((field) => field.id === position.input);
  return input && !input.hidden
    ? valueSuggestions(position, input, entities, registry)
    : [];
}

export function localPathCompletions(
  doc: TextDocument,
  position: PathPosition,
  paths: string[],
  domain: string,
) {
  return suggestionItems(
    doc,
    position,
    pathSuggestions(position, paths, () => ({
      detail:
        domain === "automation"
          ? t("automation blueprint")
          : domain === "script"
            ? t("script blueprint")
            : domain === "template"
              ? t("Template blueprint")
              : t("{0} blueprint", domain),
    })),
    0,
  );
}

export function registerBlueprintAuthoring(
  resolve: ResolveSource,
  renderTarget?: typeof renderInputTarget,
) {
  async function context(
    doc: TextDocument,
    offset: number,
    token: CancellationToken,
  ) {
    if (doc.uri.scheme !== "spook") return;
    const source = await resolve(doc, offset);
    const kind = source && blueprintKind(source);
    if (!source?.data || !kind || token.isCancellationRequested) return;
    const stale = () => token.isCancellationRequested || !source.current();
    if (stale()) return;
    return { source, data: source.data, kind, stale };
  }

  const completion = languages.registerCompletionItemProvider(
    { scheme: "spook" },
    {
      async provideCompletionItems(doc, position, token) {
        if (!doc.getText().includes("use_blueprint")) return;
        const cursor = doc.offsetAt(position);
        const found = await context(doc, cursor, token);
        if (!found) return;
        const { source, data, kind, stale } = found;
        const offset = cursor - source.start;
        const hit = blueprintPosition(source.text, offset);
        if (!hit) return;
        const index = await installedBlueprints(data, kind, source.text);
        if (!index || stale()) return;
        if (hit.kind === "value" || hit.kind === "field") {
          const input = index
            .get(hit.path)
            ?.inputs.find((field) => field.id === hit.input);
          if (!input) return [];
          return valueCompletions(
            doc,
            hit,
            input,
            data,
            () => !stale(),
            source.start,
          );
        }
        return suggestionItems(
          doc,
          hit,
          blueprintSuggestions(hit, index),
          source.start,
        );
      },
    },
    " ",
    "/",
    '"',
    "'",
  );

  const hover = languages.registerHoverProvider(
    { scheme: "spook" },
    {
      async provideHover(doc, position, token) {
        if (!doc.getText().includes("use_blueprint")) return;
        const cursor = doc.offsetAt(position);
        const found = await context(doc, cursor, token);
        if (!found) return;
        const { source, data, kind, stale } = found;
        const index = await installedBlueprints(data, kind, source.text);
        if (!index || stale()) return;
        const hit = blueprintHover(source.text, cursor - source.start, index);
        if (!hit) {
          if (!renderTarget) return;
          const target = inputTarget(doc, position, source, index);
          if (!target) return;
          const { kind: targetKind, id, range } = target;
          return renderTarget(
            data,
            targetKind,
            id,
            range,
            () => !stale(),
          ).catch(() => undefined);
        }
        return new Hover(
          blueprintMarkdown(hit.card),
          new Range(
            doc.positionAt(source.start + hit.start),
            doc.positionAt(source.start + hit.end),
          ),
        );
      },
    },
  );

  return Disposable.from(completion, hover);
}
