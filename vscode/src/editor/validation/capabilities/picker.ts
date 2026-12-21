import { t } from "../../../i18n.ts";
import {
  commands,
  Range,
  window,
  workspace,
  WorkspaceEdit,
  type Uri,
} from "vscode";
import type { ResolveSource } from "../../completion/source.ts";
import { checkSectionEdit } from "../../configuration/sections.ts";
import { validTargetId } from "../../targets/target-references.ts";
import { calls } from "./calls.ts";
import { replacements } from "./replacements.ts";

export function registerTargetPicker(resolve: ResolveSource) {
  async function choose(uri: Uri, version: number, offset: number) {
    const doc = workspace.textDocuments.find(
      (item) => item.uri.toString() === uri.toString(),
    );
    if (!doc) return;
    const linked = doc.uri.scheme !== "spook";
    const current = () =>
      !doc.isClosed &&
      version === doc.version &&
      (!linked || workspace.isTrusted);
    if (!current()) return;
    const source = await resolve(doc, offset);
    if (
      !source?.kind ||
      source.kind === "scene" ||
      !source.data ||
      !current() ||
      !source.current()
    )
      return;
    const { data, kind, text, start } = source;
    const relative = offset - start;
    const here = (span: { start: number; end: number }) =>
      span.start <= relative && relative < span.end;
    const section = { kind, text, start: 0, end: text.length };
    const call = calls(section).find((item) => item.targets.some(here));
    const target = call?.targets.find(here);
    if (!call || !target) return;

    const raw = text.slice(target.start, target.end);
    const quote = raw[0] === "'" || raw[0] === '"' ? raw[0] : "";
    const first = start + target.start;
    const last = start + target.end;
    const editable = () => {
      if (!current() || !source.current()) return false;
      if (linked) {
        try {
          checkSectionEdit(doc, source);
        } catch {
          void window.showWarningMessage(
            t("Resolve YAML errors or edit anchored or tagged YAML manually."),
          );
          return false;
        }
      }
      return doc.getText().slice(first, last) === raw;
    };
    if (!editable()) return;
    const choices = await replacements(data, call, relative);
    if (!editable()) return;
    if (!choices.length) {
      void window.showInformationMessage(
        t("No compatible replacement targets found."),
      );
      return;
    }
    const selected = await window.showQuickPick(choices, {
      title: t("Replace {0} for {1}", target.id, call.action),
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!selected || !editable() || !validTargetId("entity", selected.id))
      return;

    // The registry and action filters may have changed while the picker was open.
    data.invalidateTargets();
    data.invalidateActions();
    const latest = await replacements(data, call, relative);
    if (!editable()) return;
    if (!latest.some(({ id }) => id === selected.id)) {
      void window.showWarningMessage(
        t("The target choices changed. Choose again."),
      );
      return;
    }
    const edit = new WorkspaceEdit();
    edit.replace(
      doc.uri,
      new Range(doc.positionAt(first), doc.positionAt(last)),
      quote + selected.id + quote,
    );
    if (!(await workspace.applyEdit(edit)))
      void window.showWarningMessage(t("Could not replace the target."));
  }

  return commands.registerCommand(
    "spook.chooseActionTarget",
    async (uri: Uri, version: number, offset: number) => {
      try {
        await choose(uri, version, offset);
      } catch {
        void window.showWarningMessage(
          t(
            "Could not verify the target. Check the document and connection, then try again.",
          ),
        );
      }
    },
  );
}
