import {
  type DocumentSelector,
  type ExtensionContext,
  Hover,
  languages,
  type TextDocument,
} from "vscode";

import type { HomeData } from "../../home/home-data.ts";
import { rangeOf } from "../../yaml/ranges.ts";
import { blueprintDomain } from "../paths.ts";
import type { ConfigurationProjects } from "../workspace.ts";
import { inputCard, pathCard } from "./cards.ts";
import { blueprintCompletion } from "./completion.ts";
import { blueprintFixes } from "./fixes.ts";
import { inputHover } from "./input-hover.ts";
import {
  blueprintAt,
  blueprintDefinitions,
  blueprintReferences,
} from "./navigation.ts";
import { selectorHover } from "./selector-items.ts";

export type BlueprintHome = (
  doc: TextDocument,
) => Promise<{ data: HomeData; current: () => boolean } | undefined>;

function blueprintHover(
  selector: DocumentSelector,
  projects: ConfigurationProjects,
  live?: BlueprintHome,
) {
  return languages.registerHoverProvider(selector, {
    async provideHover(doc, position, token) {
      const version = doc.version;
      const source = await projects.get(doc);
      if (!source) return;
      const current = () =>
        source.current() &&
        doc.version === version &&
        !token?.isCancellationRequested;
      if (!current()) return;

      const offset = doc.offsetAt(position);
      if (blueprintDomain(source.path)) {
        const help = selectorHover(doc, doc.getText(), offset, 0, "blueprint");
        if (help) return help;
      }
      const hit = await blueprintAt(doc, source, offset);
      if (!current()) return;
      if (hit)
        return new Hover(
          hit.input
            ? inputCard(hit.name, hit.input)
            : pathCard(hit.path, hit.model),
          rangeOf(doc, hit.span),
        );
      if (live)
        return inputHover(doc, position, source, live, current).catch(
          () => undefined,
        );
    },
  });
}

export function registerBlueprints(
  context: ExtensionContext,
  selector: DocumentSelector,
  projects: ConfigurationProjects,
  live?: BlueprintHome,
) {
  context.subscriptions.push(
    blueprintFixes(selector, projects),
    blueprintReferences(selector, projects),
    blueprintDefinitions(selector, projects),
    blueprintHover(selector, projects, live),
    blueprintCompletion(selector, projects, live),
  );
}
