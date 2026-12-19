import { registerAuthoring } from "./authoring/providers.ts";
import {
  Disposable,
  RelativePattern,
  type DocumentSelector,
  type TextDocument,
} from "vscode";
import { registerConfigurationTriggers } from "../automations/trigger-tools.ts";
import { registerConfigurationSyntax } from "../validation/configuration-syntax.ts";
import { registerConfigurationVariables } from "../variables/variable-tools.ts";
import type { HomeData } from "../home/home-data.ts";
import { registerConfigurationOutline } from "../navigation/outline-provider.ts";
import { registerIncludeReferences } from "./parents/references.ts";
import { registerConfigurationReferences } from "../navigation/configuration-references.ts";
import { registerCallHierarchy } from "../navigation/call-hierarchy.ts";
import { registerScriptNavigation } from "../navigation/script-navigation.ts";
import { registerSelection } from "../navigation/selection-provider.ts";
import { registerColors } from "../yaml/colors.ts";
import { registerConfigurationFormatting } from "../yaml/format-provider.ts";
import type {
  configurationProjects,
  ConfigurationSource,
} from "./workspace.ts";

export type ConfigurationFile = {
  doc: TextDocument;
  selector: DocumentSelector;
  source: (target: TextDocument) => Promise<ConfigurationSource | undefined>;
};

// Register only for recognized files. A global YAML provider can displace
// formatters and color pickers belonging to unrelated projects.
export function fileProviders(
  projects: ReturnType<typeof configurationProjects>,
  live: (doc: TextDocument) => Promise<HomeData | undefined>,
) {
  const registrations = new Map<TextDocument, Disposable>();
  function remove(doc: TextDocument) {
    registrations.get(doc)?.dispose();
    registrations.delete(doc);
  }
  function update(doc: TextDocument, source?: ConfigurationSource) {
    if (!source || doc.isClosed) return remove(doc);
    if (registrations.has(doc) || /[\[\]{}*?]/.test(source.path)) return;
    const local: ConfigurationFile = {
      doc,
      selector: {
        scheme: doc.uri.scheme,
        pattern: new RelativePattern(source.folder, source.path),
      },
      async source(target) {
        if (target !== doc) return;
        const latest = await projects.get(doc);
        if (latest?.current()) return latest;
      },
    };
    registrations.set(
      doc,
      Disposable.from(
        registerAuthoring(local),
        registerConfigurationFormatting(local),
        registerColors(local),
        registerConfigurationOutline(local),
        registerSelection(local),
        registerScriptNavigation(local, live),
        registerConfigurationVariables(local),
        registerConfigurationTriggers(local),
        registerConfigurationSyntax(local),
        registerCallHierarchy(local),
        registerConfigurationReferences(local),
        registerIncludeReferences(local),
      ),
    );
  }
  return {
    update,
    remove,
    dispose() {
      for (const doc of registrations.keys()) remove(doc);
    },
  };
}
