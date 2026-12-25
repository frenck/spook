import {
  DocumentLink,
  type ExtensionContext,
  languages,
  Range,
  type Uri,
  workspace,
  type WorkspaceFolder,
} from "vscode";

import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import {
  type configurationProjects,
  projectUri,
} from "../../configuration/workspace.ts";
import type { DraftFiles } from "../../workspace/draft-files.ts";
import { blueprintSource } from "./source.ts";

export function registerBlueprintLinks(
  context: ExtensionContext,
  projects: ReturnType<typeof configurationProjects>,
  linked: (folder: WorkspaceFolder) => boolean,
  lookup: DraftFiles["lookup"],
  current: () => Remote | undefined,
) {
  const targets = new WeakMap<DocumentLink, () => Uri | undefined>();
  context.subscriptions.push(
    languages.registerDocumentLinkProvider(
      { scheme: "spook" },
      {
        async provideDocumentLinks(doc, token) {
          const draft = lookup(doc.uri);
          const remote = current();
          if (!draft || !remote || draft.home !== remote.home) return;
          const version = doc.version;
          const folders = (workspace.workspaceFolders ?? []).filter(linked);
          const source = await blueprintSource(
            draft.kind,
            doc.getText(),
            folders,
            projects.forFolder,
          );
          if (!source || token.isCancellationRequested) return;
          const valid = () => {
            const active = (workspace.workspaceFolders ?? []).filter(linked);
            return (
              current() === remote &&
              !doc.isClosed &&
              doc.version === version &&
              lookup(doc.uri) === draft &&
              source.current() &&
              active.length === folders.length &&
              folders.every(
                (folder, i) =>
                  folder.uri.toString() === active[i].uri.toString(),
              )
            );
          };
          if (!valid()) return;
          const link = new DocumentLink(
            new Range(doc.positionAt(source.start), doc.positionAt(source.end)),
          );
          link.tooltip = t("Open blueprint in linked configuration folder");
          targets.set(link, () =>
            valid() ? projectUri(source.folder, source.path) : undefined,
          );
          return [link];
        },
        resolveDocumentLink(link) {
          const target = targets.get(link)?.();
          if (!target) return;
          link.target = target;
          return link;
        },
      },
    ),
  );
}
