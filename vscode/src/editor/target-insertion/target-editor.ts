import {
  commands,
  Range,
  SnippetString,
  window,
  type ExtensionContext,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import { checkSectionEdit } from "../configuration/sections.ts";
import type { ResolveSource } from "../completion/source.ts";
import {
  targetChoices,
  blockChoices,
  applicableBlocks,
  targetSnippet,
} from "./target-blocks.ts";
import { targetSlot } from "./target-slot.ts";

export function registerTargetInsertion(
  context: ExtensionContext,
  current: () => Remote | undefined,
  resolve: ResolveSource,
) {
  context.subscriptions.push(
    commands.registerCommand("spook.insertForTarget", async () => {
      const editor = window.activeTextEditor;
      const remote = current();
      if (
        !editor ||
        !remote ||
        editor.selections.length !== 1 ||
        !editor.selection.isEmpty
      ) {
        void window.showInformationMessage(
          "Place a single cursor in an automation or script linked to Home Assistant.",
        );
        return;
      }
      const { document, selection } = editor;
      const version = document.version;
      const offset = document.offsetAt(selection.active);
      const source = await resolve(document, offset);
      const ready = () =>
        current() === remote &&
        window.activeTextEditor === editor &&
        !document.isClosed &&
        version === document.version &&
        editor.selections.length === 1 &&
        editor.selection.isEqual(selection) &&
        source?.current();
      if (!source?.data) {
        void window.showInformationMessage(
          "Open an automation or script linked to this home.",
        );
        return;
      }
      if (!ready()) return;
      const slot = targetSlot(source, offset);
      if (!slot) {
        void window.showInformationMessage(
          "Place the cursor on a blank trigger, condition or action row, or an empty list such as triggers: [].",
        );
        return;
      }
      if (document.uri.scheme !== "spook") {
        try {
          checkSectionEdit(document, source);
        } catch {
          void window.showWarningMessage(
            "Resolve YAML errors or edit anchored or tagged YAML manually.",
          );
          return;
        }
      }
      const data = source.data;
      const choices = await targetChoices(data).catch(() => undefined);
      if (!ready()) return;
      if (!choices?.length) {
        void window.showWarningMessage(
          "No targets available from Home Assistant.",
        );
        return;
      }
      const target = await window.showQuickPick(choices, {
        title: "Choose a target for the " + slot.kind,
        placeHolder:
          "Search floors, areas, labels, devices and entities by name or ID",
        matchOnDetail: true,
        matchOnDescription: true,
      });
      if (!target || !ready()) return;
      const blocks = await applicableBlocks(
        remote.client,
        slot.kind,
        target,
      ).catch(() => undefined);
      if (!ready()) return;
      if (!blocks) {
        void window.showWarningMessage(
          "Home Assistant could not list applicable " + slot.kind + "s.",
        );
        return;
      }
      if (!blocks.length) {
        void window.showInformationMessage(
          "No applicable " + slot.kind + "s for " + target.label + ".",
        );
        return;
      }
      const operations = await blockChoices(data, slot.kind, blocks);
      if (!ready()) return;
      const operation = await window.showQuickPick(operations, {
        title: "Insert " + slot.kind + " for " + target.label,
        placeHolder: "Search by name, integration or ID",
        matchOnDescription: true,
        matchOnDetail: true,
      });
      if (!operation || !ready()) return;
      const snippet = await targetSnippet(
        data,
        slot,
        target,
        operation.id,
      ).catch(() => undefined);
      if (!ready()) return;
      if (!snippet) {
        void window.showWarningMessage(
          "Could not prepare the selected " + slot.kind + ".",
        );
        return;
      }
      // Membership can change while the user is choosing an operation.
      const latest = await applicableBlocks(
        remote.client,
        slot.kind,
        target,
      ).catch(() => undefined);
      if (!ready()) return;
      if (!latest?.includes(operation.id)) {
        void window.showWarningMessage(
          latest
            ? operation.label +
                " is no longer available for " +
                target.label +
                ". Choose a target again."
            : "Home Assistant could not verify the selected " +
                slot.kind +
                ". Try again.",
        );
        return;
      }
      const range = new Range(
        document.positionAt(slot.start),
        document.positionAt(slot.end),
      );
      if (
        !(await editor.insertSnippet(new SnippetString(snippet), range, {
          undoStopBefore: true,
          undoStopAfter: true,
          keepWhitespace: true,
        }))
      )
        void window.showWarningMessage(
          "Could not insert the selected " + slot.kind + ".",
        );
    }),
  );
}
