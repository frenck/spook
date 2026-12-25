import {
  type CancellationToken,
  FilePermission,
  languages,
  type Position,
  Range,
  type TextDocument,
  window,
  workspace,
  WorkspaceEdit,
} from "vscode";

import type { Remote } from "../../../connection/session.ts";
import { countText, t } from "../../../i18n.ts";
import { yamlSelector } from "../../completion/source.ts";
import type { configurationProjects } from "../../configuration/workspace.ts";
import type { DraftFiles } from "../../workspace/draft-files.ts";
import { localLinks } from "./local-links.ts";
import { managedLinks } from "./managed-links.ts";
import { type Change, renameLinks, renameView, viewNameAt } from "./rename.ts";

type Files = Pick<DraftFiles, "lookup" | "dashboardCopies" | "referenceUri">;
const stale = t("A dashboard or its connection changed. Try the rename again.");

function range(
  doc: TextDocument,
  { start, end }: Pick<Change, "start" | "end">,
) {
  return new Range(doc.positionAt(start), doc.positionAt(end));
}

function snapshot(doc: TextDocument, files: Files) {
  const { version, uri } = doc;
  const text = doc.getText();
  const draft = files.lookup(uri);
  const revision = draft?.revision;
  return {
    doc,
    text,
    valid: () =>
      !doc.isClosed &&
      doc.version === version &&
      (uri.scheme !== "spook" ||
        (!!draft &&
          files.lookup(uri) === draft &&
          draft.revision === revision &&
          !draft.isNew &&
          !draft.busy &&
          !draft.accessIssue &&
          !draft.conflict)),
  };
}

export function registerViewRename(
  projects: Pick<ReturnType<typeof configurationProjects>, "get">,
  files: Files,
  current: () => Remote | undefined,
) {
  async function at(
    doc: TextDocument,
    position: Position,
    token: CancellationToken,
  ) {
    if (!workspace.isTrusted || token.isCancellationRequested) return;
    const draft = files.lookup(doc.uri);
    if (doc.uri.scheme === "spook" && draft?.kind !== "dashboard") return;
    const origin = snapshot(doc, files);
    const remote = current();
    const local = draft ? undefined : await projects.get(doc);
    if (local && local.data.area(local.path) !== "dashboard") return;
    const id =
      draft?.ref.id ??
      local?.data
        .dashboardRoutes()
        .find(
          (row) => row.file === local.path && row.start === 0 && row.end === 0,
        )
        ?.path.slice(1);
    if (!id) return;
    const valid = () =>
      workspace.isTrusted &&
      !token.isCancellationRequested &&
      origin.valid() &&
      (local
        ? local.current()
        : !!remote && current() === remote && draft?.home === remote.home);
    if (!valid()) return;
    const offset = doc.offsetAt(position);
    const field = viewNameAt(origin.text, id, offset);
    if (!field) return;
    const path = "/" + id + "/" + field.name;
    return {
      origin,
      id,
      offset,
      field,
      path,
      valid,
      local,
      links: () =>
        local
          ? localLinks(local, path, valid)
          : managedLinks(remote!, path, files, valid),
    };
  }
  return languages.registerRenameProvider(yamlSelector, {
    async prepareRename(doc, pos, token) {
      const target = await at(doc, pos, token);
      if (target)
        return {
          range: range(doc, target.field),
          placeholder: target.field.name,
        };
    },
    async provideRenameEdits(doc, pos, name, token) {
      const target = await at(doc, pos, token);
      if (!target) return;
      const { origin, id, offset, path, valid, local } = target;
      const next = "/" + id + "/" + name;
      const own = renameView(origin.text, id, offset, name);
      if (!own.length) return;
      const others = await target.links();
      const plan = [
        { ...origin, changes: own },
        ...others.map((item) => {
          const file = snapshot(item, files);
          const changes = renameLinks(file.text, path, next);
          if (!changes.length) throw new Error(stale);
          return { ...file, changes };
        }),
      ];
      const check = () => {
        if (
          !valid() ||
          plan.some((file) => !file.valid() || file.doc.getText() !== file.text)
        )
          throw new Error(stale);
      };
      check();
      for (const {
        doc: { uri },
      } of plan) {
        if (
          workspace.fs.isWritableFileSystem(uri.scheme) === false ||
          ((await workspace.fs.stat(uri)).permissions ?? 0) &
            FilePermission.Readonly
        )
          throw new Error(
            t("A dashboard is read-only. No files were changed."),
          );
      }
      check();
      if (others.length) {
        const lines = plan.map(({ doc, changes }) => {
          const label = local
            ? workspace.asRelativePath(doc.uri)
            : files.lookup(doc.uri)?.ref.id;
          const numbers = [
            ...new Set(
              changes.map((change) => doc.positionAt(change.start).line + 1),
            ),
          ];
          return (
            label +
            " · " +
            t(
              numbers.length === 1 ? "line {0}" : "lines {0}",
              numbers.slice(0, 6).join(", ") + (numbers.length > 6 ? "…" : ""),
            )
          );
        });
        const count =
          plan.reduce((sum, file) => sum + file.changes.length, 0) - 1;
        const scope = local
          ? t("VS Code may save these files automatically.")
          : t("Save each changed draft to publish it to Home Assistant.");
        const choice = await window.showWarningMessage(
          countText(
            count,
            "Rename “{1}” to “{2}” and update {0} link?",
            "Rename “{1}” to “{2}” and update {0} links?",
            path,
            next,
          ),
          {
            modal: true,
            detail: [
              ...lines,
              "",
              scope,
              t("Check custom cards, templates and external links separately."),
            ].join("\n"),
          },
          t("Rename and Update Links"),
        );
        if (!choice || token.isCancellationRequested) return;
        check();
      }
      const edit = new WorkspaceEdit();
      for (const { doc, changes } of plan)
        for (const change of changes)
          edit.replace(doc.uri, range(doc, change), change.text);
      return edit;
    },
  });
}
