import { registerIntegrationFixes } from "./authoring/integration-fixes.ts";
import { registerMigrationFixes } from "./authoring/migration-fixes.ts";
import { registerAliasCompletion } from "../yaml/anchors/completion.ts";
import { registerAnchorNavigation } from "../yaml/anchors/navigation.ts";
import { registerAuthoring } from "./authoring/providers.ts";
import {
  Disposable,
  RelativePattern,
  workspace,
  type DocumentSelector,
  type TextDocument,
} from "vscode";
import { registerConfigurationTriggers } from "../automations/trigger-tools.ts";
import { registerConfigurationSyntax } from "../validation/configuration-syntax.ts";
import { registerConfigurationVariables } from "../variables/variable-tools.ts";
import type { BlueprintHome } from "./blueprints/editor.ts";
import { registerConfigurationOutline } from "../navigation/outline-provider.ts";
import { registerIncludeReferences } from "./parents/references.ts";
import { registerConfigurationReferences } from "../navigation/configuration-references.ts";
import { registerCallHierarchy } from "../navigation/call-hierarchy.ts";
import { registerScriptCompletion } from "../navigation/script-navigation.ts";
import { registerSelection } from "../navigation/selection-provider.ts";
import { registerConfigurationHighlighting } from "./highlighting/provider.ts";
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

// A disabled provider must be unregistered so VS Code can offer another
// formatter. Each recognized file follows its own folder's setting.
function fileFormatter(local: ConfigurationFile) {
  const { doc } = local;
  let formatter: Disposable | undefined;
  function refresh() {
    const enabled = workspace
      .getConfiguration("spook.yaml", doc.uri)
      .get("registerFileFormatter", true);
    if (enabled && !doc.isClosed) {
      formatter ??= registerConfigurationFormatting(local);
    } else {
      formatter?.dispose();
      formatter = undefined;
    }
  }
  refresh();
  return Disposable.from(
    workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration("spook.yaml.registerFileFormatter", doc.uri)
      )
        refresh();
    }),
    new Disposable(() => formatter?.dispose()),
  );
}

// Register only for recognized files. A global YAML provider can displace
// formatters and color pickers belonging to unrelated projects.
export function fileProviders(
  projects: ReturnType<typeof configurationProjects>,
  live: BlueprintHome,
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
        registerAuthoring(local, live),
        registerIntegrationFixes(local),
        registerMigrationFixes(local, live),
        registerAliasCompletion(local),
        registerAnchorNavigation(local),
        fileFormatter(local),
        registerColors(local),
        registerConfigurationHighlighting(local),
        registerConfigurationOutline(local),
        registerSelection(local),
        registerScriptCompletion(local, async (doc) => (await live(doc))?.data),
        registerConfigurationVariables(local),
        registerConfigurationTriggers(local),
        registerConfigurationSyntax(local),
        registerCallHierarchy(local, async (doc) => (await live(doc))?.data),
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
