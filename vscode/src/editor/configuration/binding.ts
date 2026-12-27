import {
  type ExtensionContext,
  languages,
  type TextDocument,
  window,
  workspace,
  type WorkspaceFolder,
} from "vscode";
import { isMap, isSeq } from "yaml";

import { onHomeNames } from "../../connection/home-name.ts";
import { setContext } from "../../context-key.ts";
import { t } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";
import { openCommand } from "../workspace/document-commands.ts";
import { configurationScheme } from "../workspace/home-workspace.ts";
import { FileContext } from "./file-context.ts";
import { folderStatus, localChecks } from "./file-status.ts";
import { FolderLinks, type LinkHost } from "./folder-links.ts";
import { instructionTopics } from "./instruction-topics.ts";
import { flowContext } from "./package-scope.ts";
import { blueprintDomain } from "./paths.ts";
import { configurationYaml, documentSections } from "./sections.ts";
import type {
  ConfigurationProjects,
  ConfigurationSource,
} from "./workspace.ts";

// A view with a strategy is made by Home Assistant, so it names no targets.
function hasOwnViews(doc: TextDocument) {
  const { warnings, contents } = configurationYaml(doc);
  if (warnings.length || !isMap(contents) || contents.has("strategy"))
    return false;
  const views = contents.get("views", true);
  return (
    isSeq(views) &&
    views.items.some((view) => isMap(view) && !view.has("strategy"))
  );
}

export function registerBindings(
  context: ExtensionContext,
  projects: ConfigurationProjects,
  host: LinkHost,
) {
  const { current, unready } = host;
  const links = new FolderLinks(context, projects, {
    ...host,
    changed() {
      host.changed();
      void refresh();
    },
  });
  const status = languages.createLanguageStatusItem("spook.configuration", []);
  status.name = t("Spook configuration");
  const file = new FileContext();
  let revision = 0;

  function linked(folder: WorkspaceFolder) {
    const remote = current();
    return (
      !!remote && workspace.isTrusted && links.homeOf(folder) === remote.home
    );
  }

  function matches(source: ConfigurationSource) {
    return source.current() && linked(source.folder);
  }

  async function refresh() {
    void setContext(
      "spook.hasLinkedFolder",
      !!workspace.workspaceFolders?.some(linked),
    );
    links.offer.refresh();
    const request = ++revision;
    const doc = window.activeTextEditor?.document;
    const source = doc && (await projects.get(doc));
    if (request !== revision || doc !== window.activeTextEditor?.document)
      return;
    if (!doc || !source || !source.current() || !workspace.isTrusted) {
      file.clear();
      status.selector = [];
      return;
    }
    show(doc, source);
  }

  function show(doc: TextDocument, source: ConfigurationSource) {
    const { data, path, folder } = source;
    const dashboard = data.area(path) === "dashboard";
    file.setFile(true);
    file.followTopics(doc, instructionTopics(doc, source));
    file.setDashboard(dashboard);

    const home = links.homeOf(folder);
    const remote = current();
    const active = !!home && remote?.home === home;
    const sections = documentSections(doc, flowContext(source));
    // A blueprint has no flow of its own to check, only what its inputs make of it.
    file.setLinked(active, sections.length > 0 && !blueprintDomain(path));

    const broken = configurationYaml(doc).errors.length > 0;
    const targets =
      active &&
      !broken &&
      (dashboard ? hasOwnViews(doc) : sections.length > 0) &&
      can(remote, "target.registry") &&
      workspace.getConfiguration("spook.checks").get("namesAndFields", true);
    const { text, connection, command } = folderStatus({
      mounted: folder.uri.scheme === configurationScheme,
      home,
      active,
      targets,
      unready: unready(),
    });

    status.text = text;
    status.detail = [
      broken
        ? t("Fix YAML syntax errors to enable structural checks.")
        : localChecks(
            source,
            sections.map((section) => section.kind),
          ),
      data.limited && t("The include scan was incomplete."),
      connection,
    ]
      .filter(Boolean)
      .join(" ");
    status.command = command;
    status.selector = {
      scheme: folder.uri.scheme,
      pattern: "**/*.{yaml,yml}",
    };
  }

  context.subscriptions.push(
    status,
    links.offer,
    onHomeNames(() => void refresh()),
    {
      dispose: () => {
        file.setLinked(false);
        file.clearTopics();
        revision++;
      },
    },
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("spook.checks.namesAndFields"))
        void refresh();
    }),
    window.onDidChangeActiveTextEditor(() => {
      file.clear();
      status.selector = [];
      void refresh();
    }),
    openCommand("linkConfiguration", () => links.configure("link")),
    openCommand("resumeConfiguration", () => links.configure("resume")),
    openCommand("unlinkConfiguration", () => links.configure("unlink")),
  );

  return {
    linked,
    matches,
    refresh,
    configurationCreated: links.offer.refresh,
    activeConfiguration: () => file.isFile(),
    activeDashboard: () => file.isDashboard(),
    updateTopics: () => file.updateTopics(),
    activeTopics: () => file.activeTopics(),
  };
}
