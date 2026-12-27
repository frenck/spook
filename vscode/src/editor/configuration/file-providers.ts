import {
  Disposable,
  type DocumentSelector,
  languages,
  RelativePattern,
  type TextDocument,
  workspace,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { registerConfigurationTriggers } from "../automations/trigger-tools.ts";
import { registerCallHierarchy } from "../navigation/call-hierarchy.ts";
import { registerConfigurationOutline } from "../navigation/outline-provider.ts";
import { registerScriptCompletion } from "../navigation/script-navigation.ts";
import { registerSelection } from "../navigation/selection-provider.ts";
import { registerConfigurationSyntax } from "../validation/configuration-syntax.ts";
import { registerConfigurationVariables } from "../variables/variable-tools.ts";
import { registerAliasCompletion } from "../yaml/anchors/completion.ts";
import { registerAnchorNavigation } from "../yaml/anchors/navigation.ts";
import { registerColors } from "../yaml/colors.ts";
import { registerConfigurationFormatting } from "../yaml/format-provider.ts";
import { registerMistakeFixes } from "../yaml/mistakes/fixes.ts";
import { registerIntegrationFixes } from "./authoring/integration-fixes.ts";
import { registerMigrationFixes } from "./authoring/migration-fixes.ts";
import { registerAuthoring } from "./authoring/providers.ts";
import type { BlueprintHome } from "./blueprints/editor.ts";
import { fileMistakes } from "./file-mistakes.ts";
import { registerConfigurationHighlighting } from "./highlighting/provider.ts";
import { registerIdFixes } from "./ids/fixes.ts";
import { registerQuoteFixes } from "./quotes/fixes.ts";
import type {
  ConfigurationProjects,
  ConfigurationSource,
} from "./workspace.ts";

export type ConfigurationFile = {
  doc: TextDocument;
  selector: DocumentSelector;
  source: (target: TextDocument) => Promise<ConfigurationSource | undefined>;
};

// A disabled provider must be unregistered so VS Code can offer another
// formatter.
function fileFormatter(
  local: ConfigurationFile,
  live: BlueprintHome,
  current?: () => Remote | undefined,
) {
  const { doc } = local;
  let formatter: Disposable | undefined;
  function refresh() {
    const format = workspace
      .getConfiguration("spook.yaml")
      .get<string>("format", "all");
    if (format !== "off" && !doc.isClosed) {
      formatter ??= registerConfigurationFormatting(local, live, current);
    } else {
      formatter?.dispose();
      formatter = undefined;
    }
  }
  refresh();
  return Disposable.from(
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("spook.yaml.format")) refresh();
    }),
    new Disposable(() => {
      formatter?.dispose();
    }),
  );
}

const isPlain = ({ languageId }: TextDocument) =>
  languageId === "yaml" || languageId === "plaintext";

// A file association can deliberately select ordinary YAML. Check the
// configured glob even if VS Code would infer that language from the suffix.
// An association also stays behind when the extension with its language goes.
// VS Code then opens the file as plain text, which nobody chose.
async function selectLanguage(doc: TextDocument) {
  const { languageId } = doc;
  if (!isPlain(doc)) return;
  if (
    !workspace
      .getConfiguration("spook.yaml", doc.uri)
      .get("autoSelectLanguage", true)
  )
    return;
  const associations = workspace
    .getConfiguration("files", doc.uri)
    .get<Record<string, string>>("associations", {});
  const chosen = Object.keys(associations).filter((glob) => {
    const pattern = glob.includes("/") ? glob : "**/" + glob;
    return languages.match({ pattern }, doc);
  });
  if (chosen.length) {
    const known = await languages.getLanguages();
    if (chosen.some((glob) => known.includes(associations[glob]))) return;
    // What a person chose in the meantime wins, ordinary YAML too.
    if (doc.isClosed || doc.languageId !== languageId) return;
  }

  await languages.setTextDocumentLanguage(doc, "spook-yaml");
}

// Register only for recognized files. A global YAML provider can displace
// formatters and color pickers belonging to unrelated projects.
export function fileProviders(
  projects: ConfigurationProjects,
  live: BlueprintHome,
  current?: () => Remote | undefined,
) {
  const registrations = new Map<TextDocument, Disposable>();
  const initialized = new WeakSet<TextDocument>();
  function remove(doc: TextDocument) {
    registrations.get(doc)?.dispose();
    registrations.delete(doc);
  }
  function update(doc: TextDocument, source?: ConfigurationSource) {
    if (!source || doc.isClosed) return remove(doc);
    if (!initialized.has(doc)) {
      initialized.add(doc);
      // The editor may have closed during the switch.
      void selectLanguage(doc).catch(() => undefined);
    }
    if (registrations.has(doc) || /[[\]{}*?]/.test(source.path)) return;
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
        registerQuoteFixes(local),
        registerIdFixes(local),
        registerMistakeFixes(local.selector, async (target) => {
          const latest = await local.source(target);
          return latest && fileMistakes(target, latest);
        }),
        registerMigrationFixes(local, live),
        registerAliasCompletion(local),
        registerAnchorNavigation(local),
        fileFormatter(local, live, current),
        registerColors(local),
        registerConfigurationHighlighting(local),
        registerConfigurationOutline(local),
        registerSelection(local),
        registerScriptCompletion(local, async (doc) => (await live(doc))?.data),
        registerConfigurationVariables(local),
        registerConfigurationTriggers(local),
        registerConfigurationSyntax(local),
        registerCallHierarchy(local, async (doc) => (await live(doc))?.data),
      ),
    );
  }
  // Typing can start right after a file opens. The debounced check starts
  // over with every key, and until it runs the file would have no providers.
  async function open(doc: TextDocument) {
    let version: number;
    do {
      version = doc.version;
      const source = await projects.get(doc);
      if (source) return update(doc, source);
    } while (!doc.isClosed && doc.version !== version);
  }
  return {
    open,
    update,
    remove(doc: TextDocument) {
      // A language switch closes and reopens the same live document. Honor
      // manual changes even if the initial project scan is still pending.
      if (!doc.isClosed) initialized.add(doc);
      remove(doc);
    },
    dispose() {
      for (const doc of registrations.keys()) remove(doc);
    },
  };
}
