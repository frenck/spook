import {
  EventEmitter,
  type ExtensionContext,
  type TextDocument,
  workspace,
} from "vscode";

import type { ConnectionHost } from "../../connection/host.ts";
import type { Remote } from "../../connection/session.ts";
import type { Unready } from "../../connection/status-bar.ts";
import { registerReview } from "../../reviews/prompt.ts";
import { registerConfigHelperHint } from "../configuration/config-helper.ts";
import { registerLinkedEditor } from "../configuration/linked-editor.ts";
import { configurationProjects } from "../configuration/workspace.ts";
import { registerNavigationChecks } from "../dashboards/navigation-checks.ts";
import type { EditorAPI } from "../drafts/draft.ts";
import type { VersionKeeper } from "../drafts/history/keeper.ts";
import { LiveHome } from "../live-home.ts";
import { draftSources } from "../sources.ts";
import { registerFiles } from "../workspace/draft-files.ts";
import { editorContext } from "../workspace/editor-context.ts";
import { documentOpening } from "../workspace/opening.ts";
import type { recentDocuments } from "../workspace/recent.ts";
import { forgetTokens } from "../yaml/tokens.ts";

declare const __SPOOK_MARKETPLACE__: boolean;

// What the extension brings along: how to reach a home, and what it knows from
// before.
export type Options = {
  home: EditorAPI;
  select: () => Promise<Remote | undefined>;
  startup: (() => Promise<unknown>) | undefined;
  connectLinked: (home: string) => Promise<Remote | undefined>;
  // A home that answers, but has no Spook running.
  unready: () => Unready | undefined;
  recent: ReturnType<typeof recentDocuments>;
  keeper: VersionKeeper;
  handoff?: ConnectionHost["registerHandoff"];
  welcomeVisible?: (visible: boolean, source?: string) => void;
  inStudio?: boolean;
};

export type Shared = ReturnType<typeof registerShared>;

// What every group of features works with: the home, the drafts, and the files
// of a configuration.
export function registerShared(
  context: ExtensionContext,
  options: Options,
  noticed: EditorAPI["noticed"],
) {
  // First of all listeners, so that the others keep what they read of the new
  // text. A log that is open changes all the time, and is not YAML.
  context.subscriptions.push(
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (contentChanges.length && document.uri.scheme !== "output")
        forgetTokens();
    }),
    workspace.onDidCloseTextDocument(forgetTokens),
    { dispose: forgetTokens },
  );

  const { startup, select, connectLinked, unready, recent } = options;
  const api: EditorAPI = { ...options.home, noticed };
  const files = registerFiles(context, api, startup);
  const { lookup } = files;
  const home = new LiveHome(lookup);
  const { current } = home;

  const projects = configurationProjects();
  if (typeof __SPOOK_MARKETPLACE__ !== "undefined" && __SPOOK_MARKETPLACE__)
    registerReview(
      context,
      async (doc) => {
        if (doc.uri.scheme === "spook") return !!lookup(doc.uri);
        return !!(await projects.get(doc))?.current();
      },
      true,
    );
  registerConfigHelperHint(
    context,
    async (doc) => !!(await projects.get(doc))?.current(),
  );

  // Home Assistant YAML, with or without a connection.
  const recognized = async (doc: TextDocument) =>
    doc.uri.scheme === "spook"
      ? !!lookup(doc.uri)
      : doc.languageId === "spook-yaml" || !!(await projects.get(doc));

  // A folder was linked to a home, or it no longer is.
  const relinked = new EventEmitter<void>();
  // The files of a configuration are not what they were, or belong to another
  // home now.
  const filesChanged = new EventEmitter<void>();
  context.subscriptions.push(relinked, filesChanged);

  const refreshNavigation = registerNavigationChecks(context, projects, lookup);
  filesChanged.event(refreshNavigation);

  const linked = registerLinkedEditor(context, projects, {
    current,
    select,
    connectLinked,
    unready,
    inStudio: !!options.inStudio,
    changed() {
      relinked.fire();
      filesChanged.fire();
    },
  });

  return {
    ...options,
    context,
    api,
    files,
    home,
    projects,
    recognized,
    linked,
    relinked,
    filesChanged,
    refreshNavigation,
    opening: documentOpening({ api, files, current, linked, recent }),
    contextKeys: editorContext(lookup, linked.activeConfiguration),
    sources: draftSources(home, lookup, linked),
  };
}
