import {
  commands,
  Range,
  Uri,
  window,
  type QuickPickItem,
  type TextEditor,
} from "vscode";
import type { ResolveSource } from "../completion/source.ts";
import type { HomeData } from "../home/home-data.ts";
import { iconBrowser } from "./icon-browser.ts";
import { canonicalIcon, type IconChoice } from "./icon-catalog.ts";
import { iconImage } from "./icon-drawings.ts";
import { iconPosition } from "./icon-position.ts";

export function registerIconPicker(resolve: ResolveSource) {
  return commands.registerCommand("spook.pickIcon", async () => {
    const editor = window.activeTextEditor;
    if (!editor) return;
    const { document } = editor;
    const version = document.version;
    const offset = document.offsetAt(editor.selection.active);
    const source = await resolve(document, offset);
    if (editor !== window.activeTextEditor || document.version !== version)
      return;
    const data = source?.data;
    if (!source || !data?.iconCatalog || !source.current()) {
      void window.showInformationMessage(
        "Connect to a home with icon search support and link the configuration folder for local files.",
      );
      return;
    }
    pickIcon(editor, data, source.current, offset);
  });
}

type IconItem = QuickPickItem & { id?: string };

export function pickIcon(
  editor: TextEditor,
  data: HomeData,
  currentSource: () => boolean,
  offset: number,
) {
  const { document: doc } = editor;
  const version = doc.version;
  const span = iconPosition(doc.getText(), offset);
  if (!span) {
    void window.showInformationMessage(
      "Place the cursor in an icon value first.",
    );
    return;
  }
  const range = new Range(doc.positionAt(span.start), doc.positionAt(span.end));
  const picker = window.createQuickPick<IconItem>();
  picker.title = "Choose a Home Assistant icon";
  picker.placeholder = "Search by name, keyword or set, such as mdi:lamp";
  picker.matchOnDescription = true;
  const catalog = data
    .iconCatalog?.()
    .then(iconBrowser)
    .catch(() => undefined);
  const value = span.value;
  let matches: IconChoice[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  const stale = () =>
    window.activeTextEditor !== editor ||
    doc.isClosed ||
    doc.version !== version ||
    !currentSource();

  async function search(query: string, current: number) {
    const icons = await catalog;
    if (generation !== current) return;
    if (stale() || !icons) {
      picker.hide();
      void window.showWarningMessage(
        "Could not load icons. Check the draft and connection.",
      );
      return;
    }
    matches = icons.search(query);
    if (!query && value) {
      const id = canonicalIcon(value);
      const pinned = matches.find((icon) => icon.id === id);
      if (pinned)
        matches = [
          { ...pinned, id: value },
          ...matches.filter((icon) => icon !== pinned),
        ];
    }
    await showMore(current, []);
  }

  async function showMore(current: number, previous: IconItem[]) {
    picker.busy = true;
    const choices = matches.slice(previous.length, previous.length + 40);
    const drawings = await data
      .icons?.(choices.map(({ id }) => id))
      .catch(() => undefined);
    if (generation !== current) return;
    if (stale()) return picker.hide();
    const items: IconItem[] = choices.map(({ id }) => {
      const drawing = drawings?.get(id);
      const light = iconImage(drawing, false);
      const dark = iconImage(drawing, true);
      return {
        id,
        label:
          id
            .split(":")[1]
            .replace(/[-_]+/g, " ")
            .trim()
            .replace(/^./, (c) => c.toUpperCase()) || id,
        alwaysShow: true,
        description: id === value ? id + " · Current" : id,
        iconPath:
          light && dark
            ? { light: Uri.parse(light), dark: Uri.parse(dark) }
            : undefined,
      };
    });
    const count = previous.length + items.length;
    if (count < matches.length)
      items.push({
        label: "$(chevron-down) Show more icons",
        description: `${count} of ${matches.length}`,
        alwaysShow: true,
      });
    picker.items = previous.concat(items);
    if (items.length) picker.activeItems = [items[0]];
    picker.busy = false;
  }

  picker.onDidChangeValue((query) => {
    clearTimeout(timer);
    const current = ++generation;
    picker.busy = true;
    timer = setTimeout(() => void search(query.trim(), current), 150);
  });
  picker.onDidHide(() => {
    ++generation;
    clearTimeout(timer);
    picker.dispose();
  });
  picker.onDidAccept(async () => {
    const choice = picker.selectedItems[0];
    if (!choice || picker.busy || !picker.items.includes(choice)) return;
    const { id } = choice;
    if (!id) return showMore(generation, picker.items.slice(0, -1));
    picker.hide();
    if (id === value) return;
    if (
      stale() ||
      !(await editor.edit((builder) => builder.replace(range, id)))
    )
      void window.showWarningMessage(
        "The editor changed. Choose an icon again.",
      );
  });
  picker.busy = true;
  picker.show();
  void search("", ++generation);
}
