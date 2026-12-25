import {
  commands,
  type QuickPickItem,
  Range,
  type TextEditor,
  Uri,
  window,
} from "vscode";

import { t } from "../../i18n.ts";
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
        t(
          "Connect to a home with icon search support and link the configuration folder for local files.",
        ),
      );
      return;
    }
    pickIcon(editor, data, source.current, offset);
  });
}

// An omitted ID pages through the catalog. Null explicitly clears an override.
type IconItem = QuickPickItem & { id?: string | null };
type Selection = string | null | undefined;

export async function chooseDocumentIcon(
  data: HomeData,
  title: string,
  icon: string | undefined,
  current: () => boolean,
): Promise<Selection> {
  if (!current()) return;
  return new Promise((resolve) => {
    openPicker(data, {
      title,
      value: icon,
      reset: !!icon,
      stale: () => !current(),
      finish: (selection) => resolve(current() ? selection : undefined),
    });
  });
}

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
      t("Place the cursor in an icon value first."),
    );
    return;
  }
  const range = new Range(doc.positionAt(span.start), doc.positionAt(span.end));
  const stale = () =>
    window.activeTextEditor !== editor ||
    doc.isClosed ||
    doc.version !== version ||
    !currentSource();
  openPicker(data, {
    title: t("Choose a Home Assistant icon"),
    value: span.value,
    reset: false,
    stale,
    async finish(id) {
      if (!id || id === span.value) return;
      if (
        stale() ||
        !(await editor.edit((builder) => builder.replace(range, id)))
      )
        void window.showWarningMessage(
          t("The editor changed. Choose an icon again."),
        );
    },
  });
}

function openPicker(
  data: HomeData,
  {
    title,
    value,
    reset,
    stale,
    finish,
  }: {
    title: string;
    value?: string;
    reset: boolean;
    stale: () => boolean;
    finish: (selection: Selection) => void;
  },
) {
  const picker = window.createQuickPick<IconItem>();
  picker.title = title;
  picker.placeholder = t("Search by name, keyword or set, such as mdi:lamp");
  picker.matchOnDescription = true;
  const catalog = data
    .iconCatalog?.()
    .then(iconBrowser)
    .catch(() => undefined);
  const defaultIcon: IconItem = {
    id: null,
    label: "$(discard) " + t("Use default icon"),
    description: t("Remove the icon override"),
    alwaysShow: true,
  };
  let selection: Selection;
  let showDefault = false;
  let matches: IconChoice[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;

  async function search(query: string, current: number) {
    const icons = await catalog;
    if (generation !== current) return;
    if (stale()) return picker.hide();
    if (!icons) {
      picker.hide();
      void window.showWarningMessage(
        t("Could not load icons. Check the connection."),
      );
      return;
    }
    showDefault = reset && !query;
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
        description: id === value ? id + " · " + t("Current") : id,
        iconPath:
          light && dark
            ? { light: Uri.parse(light), dark: Uri.parse(dark) }
            : undefined,
      };
    });
    const count = previous.length + items.length;
    if (count < matches.length)
      items.push({
        label: "$(chevron-down) " + t("Show more icons"),
        description: t("{0} of {1}", count, matches.length),
        alwaysShow: true,
      });
    const rows = previous.concat(items);
    if (showDefault) rows.splice(rows[0]?.id === value ? 1 : 0, 0, defaultIcon);
    picker.items = rows;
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
    finish(selection);
  });
  picker.onDidAccept(async () => {
    const choice = picker.selectedItems[0];
    if (!choice || picker.busy || !picker.items.includes(choice)) return;
    if (choice.id === undefined) {
      if (stale()) return picker.hide();
      return showMore(
        generation,
        picker.items.filter((item) => typeof item.id === "string"),
      );
    }
    selection = choice.id;
    picker.hide();
  });
  picker.busy = true;
  picker.show();
  void search("", ++generation);
}
