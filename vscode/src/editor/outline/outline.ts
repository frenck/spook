import {
  commands,
  type ExtensionContext,
  languages,
  type Uri,
  window,
  workspace,
} from "vscode";

import type { Away } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";
import type { ResolveSource } from "../completion/source.ts";
import type { Draft } from "../drafts/draft.ts";
import type { RunMatch } from "../runs/run-matches.ts";
import { OutlineFollower } from "./outline-follower.ts";
import { revealCommand } from "./view.ts";

// The returned function reads everything again after the home changed.
export function registerOutline(
  context: ExtensionContext,
  resolve: ResolveSource,
  current: () => Remote | undefined,
  documents: {
    lookup: (uri: Uri) => Draft | undefined;
    open: (remote: Remote, match: RunMatch) => Promise<void>;
  },
) {
  const outline = new OutlineFollower({ resolve, current, ...documents });
  const { tree } = outline.view;

  context.subscriptions.push(
    outline,
    tree.onDidChangeVisibility(() => outline.visibilityChanged()),
    window.onDidChangeWindowState(() => outline.visibilityChanged()),
    window.onDidChangeActiveTextEditor(() => outline.editorChanged()),
    window.onDidChangeTextEditorSelection((event) =>
      outline.selectionChanged(event),
    ),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) =>
      outline.textChanged(document, contentChanges),
    ),
    workspace.onDidCloseTextDocument((doc) => outline.closed(doc)),
    languages.onDidChangeDiagnostics(({ uris }) =>
      outline.diagnosticsChanged(uris),
    ),
    commands.registerCommand("spook.refreshOutline", () => outline.refresh()),
    commands.registerCommand("spook.pinOutline", () => outline.pin()),
    commands.registerCommand("spook.unpinOutline", () => outline.unpin()),
    commands.registerCommand(
      revealCommand,
      (key: unknown, id: unknown, start?: unknown) =>
        outline.reveal(key, id, start),
    ),
  );
  return (away?: Away) => outline.refreshHome(away);
}
