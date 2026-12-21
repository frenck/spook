import { t } from "../../i18n.ts";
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

type Search = Awaited<ReturnType<typeof targetChoices>>;
type Choice = ReturnType<Search>["items"][number];

async function pickTarget(search: Search, title: string) {
  const picker = window.createQuickPick<Choice>();
  picker.placeholder = t(
    "Search floors, areas, labels, devices and entities by name or ID",
  );
  function update(query: string) {
    const { items, total } = search(query);
    picker.title =
      total > items.length
        ? title + " · " + t("Showing {0} of {1} matches", items.length, total)
        : title;
    picker.items = items;
    return total;
  }
  try {
    if (!update("")) {
      void window.showWarningMessage(
        t("No targets available from Home Assistant."),
      );
      return;
    }
    return await new Promise<Choice | undefined>((resolve) => {
      picker.onDidChangeValue(update);
      picker.onDidAccept(() => resolve(picker.selectedItems[0]));
      picker.onDidHide(() => resolve(undefined));
      picker.show();
    });
  } finally {
    picker.dispose();
  }
}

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
          t(
            "Place a single cursor in an automation or script linked to Home Assistant.",
          ),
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
          t("Open an automation or script linked to this home."),
        );
        return;
      }
      if (!ready()) return;
      const slot = targetSlot(source, offset);
      if (!slot) {
        void window.showInformationMessage(
          t(
            "Place the cursor on a blank trigger, condition or action row, or an empty list such as triggers: [].",
          ),
        );
        return;
      }
      if (document.uri.scheme !== "spook") {
        try {
          checkSectionEdit(document, source);
        } catch {
          void window.showWarningMessage(
            t("Resolve YAML errors or edit anchored or tagged YAML manually."),
          );
          return;
        }
      }
      const data = source.data;
      const choices = await targetChoices(data).catch(() => undefined);
      if (!ready()) return;
      if (!choices) {
        void window.showWarningMessage(
          t("No targets available from Home Assistant."),
        );
        return;
      }
      const target = await pickTarget(
        choices,
        t("Choose a target for the {0}", t(slot.kind)),
      );
      if (!target || !ready()) return;
      const blocks = await applicableBlocks(
        remote.client,
        slot.kind,
        target,
      ).catch(() => undefined);
      if (!ready()) return;
      if (!blocks) {
        void window.showWarningMessage(
          slot.kind === "trigger"
            ? t("Home Assistant could not list applicable triggers.")
            : slot.kind === "condition"
              ? t("Home Assistant could not list applicable conditions.")
              : t("Home Assistant could not list applicable actions."),
        );
        return;
      }
      if (!blocks.length) {
        void window.showInformationMessage(
          slot.kind === "trigger"
            ? t("No applicable triggers for {0}.", target.label)
            : slot.kind === "condition"
              ? t("No applicable conditions for {0}.", target.label)
              : t("No applicable actions for {0}.", target.label),
        );
        return;
      }
      const operations = await blockChoices(data, slot.kind, blocks);
      if (!ready()) return;
      const operation = await window.showQuickPick(operations, {
        title: t("Insert {0} for {1}", t(slot.kind), target.label),
        placeHolder: t("Search by name, integration or ID"),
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
          t("Could not prepare the selected {0}.", t(slot.kind)),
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
            ? t(
                "{0} is no longer available for {1}. Choose a target again.",
                operation.label,
                target.label,
              )
            : t(
                "Home Assistant could not verify the selected {0}. Try again.",
                slot.kind,
              ),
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
          t("Could not insert the selected {0}.", t(slot.kind)),
        );
    }),
  );
}
