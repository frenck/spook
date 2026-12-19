import {
  commands,
  Range,
  Uri,
  window,
  type QuickPickItem,
  type TextDocument,
  type TextEditor,
} from "vscode";
import type { HomeData } from "../home/home-data.ts";
import { iconChoices } from "./icon-catalog.ts";
import { iconImage } from "./icon-drawings.ts";
import { iconPosition } from "./icon-position.ts";

type Connection = (doc: TextDocument) => HomeData | undefined;

export function registerIconPicker(dataFor: Connection) {
  return commands.registerCommand("spook.pickIcon", () => {
    const editor = window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== "spook") return;
    const data = dataFor(editor.document);
    if (!data?.iconCatalog) {
      void window.showInformationMessage(
        "Connect to a home with icon search support.",
      );
      return;
    }
    pickIcon(editor, data, dataFor);
  });
}

function pickIcon(editor: TextEditor, data: HomeData, dataFor: Connection) {
  const { document: doc } = editor;
  const version = doc.version;
  const span = iconPosition(
    doc.getText(),
    doc.offsetAt(editor.selection.active),
  );
  if (!span) {
    void window.showInformationMessage(
      "Place the cursor in an icon value first.",
    );
    return;
  }
  const range = new Range(doc.positionAt(span.start), doc.positionAt(span.end));
  const picker = window.createQuickPick<QuickPickItem>();
  picker.title = "Choose a Home Assistant icon";
  picker.placeholder = "Search by name, keyword or set, such as mdi:lamp";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  const stale = () =>
    doc.isClosed || doc.version !== version || dataFor(doc) !== data;

  async function search(query: string, current: number) {
    const icons = await data.iconCatalog?.().catch(() => undefined);
    if (generation !== current) return;
    if (stale() || !icons) {
      picker.hide();
      void window.showWarningMessage(
        "Could not load icons. Check the draft and connection.",
      );
      return;
    }
    const choices = iconChoices(icons, query.trim(), 40);
    const drawings = await data
      .icons?.(choices.map(({ id }) => id))
      .catch(() => undefined);
    if (generation !== current) return;
    picker.items = choices.map(({ id, keywords }) => {
      const drawing = drawings?.get(id);
      const light = iconImage(drawing, false);
      const dark = iconImage(drawing, true);
      return {
        label: id,
        alwaysShow: true,
        description: keywords.slice(0, 3).join(" · "),
        iconPath:
          light && dark
            ? { light: Uri.parse(light), dark: Uri.parse(dark) }
            : undefined,
      };
    });
    picker.busy = false;
  }

  picker.onDidChangeValue((query) => {
    clearTimeout(timer);
    const current = ++generation;
    picker.busy = true;
    timer = setTimeout(() => void search(query, current), 150);
  });
  picker.onDidHide(() => {
    ++generation;
    clearTimeout(timer);
    picker.dispose();
  });
  picker.onDidAccept(async () => {
    const choice = picker.selectedItems[0];
    if (!choice || picker.busy) return;
    picker.hide();
    if (
      stale() ||
      window.activeTextEditor !== editor ||
      !(await editor.edit((builder) => builder.replace(range, choice.label)))
    )
      void window.showWarningMessage(
        "The editor changed. Choose an icon again.",
      );
  });
  picker.busy = true;
  picker.show();
  void search("", ++generation);
}
