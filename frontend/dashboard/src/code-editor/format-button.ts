/**
 * The Format button, on the toolbar of a code editor that holds a template.
 *
 * Selected, it sends the text to Spook (`spook/template/format`), the same
 * formatter AI agents use, and puts back what comes back. Only the part that
 * changed is replaced, in one go: one undo step undoes it. The formatter
 * never changes what a template renders, and leaves alone a template it is
 * not sure of, or one Home Assistant cannot read. Then nothing happens.
 *
 * The toolbar is Home Assistant's own: `toolbarItems` of the editor, which a
 * page like the template tool fills too. Spook's button goes after the
 * page's, and comes back when the page hands the editor new ones.
 */
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import { formatTemplate } from "@spook/shared/websocket/template-format";
import type { CustomIcon } from "../icon-loader";

/* eslint-disable @typescript-eslint/no-explicit-any -- CodeMirror is Home
   Assistant's copy, and its types are not ours to import. */

export interface ToolbarItem {
  id?: string;
  path: string;
  label: string;
  tooltip?: string;
  action?: (event: Event) => unknown;
}

export interface FormattableEditor extends HTMLElement {
  codemirror?: any;
  mode?: string;
  readOnly?: boolean;
  hasToolbar?: boolean;
  toolbarItems?: (ToolbarItem | string)[];
}

export const BUTTON_ID = "spook-format-template";
const ICON = "code-braces-format";

// The latest call for each editor. The icon and the strings load while the
// switch can flip: only the latest call changes the toolbar after that.
const latestCalls = new WeakMap<object, number>();

// The icon, from Spook's own set. Loaded once a page, and tried again
// after a failure.
let iconPath: Promise<string> | undefined;

function loadIconPath(): Promise<string> {
  iconPath ??= Promise.resolve(window.customIcons?.spook?.getIcon(ICON))
    .then((icon: CustomIcon | undefined) => {
      if (typeof icon?.path !== "string") {
        throw new Error("No icon");
      }
      return icon.path;
    })
    .catch((error: unknown) => {
      // No icon, or its chunk did not load, like while offline: the next
      // update asks again.
      iconPath = undefined;
      throw error;
    });
  return iconPath;
}

/** Whether the editor shows the button: a template that can be edited. */
export function wantsFormatButton(editor: FormattableEditor): boolean {
  return (
    editor.mode === "jinja2" &&
    !editor.readOnly &&
    editor.hasToolbar !== false &&
    Boolean(editor.codemirror)
  );
}

function hasButton(editor: FormattableEditor): boolean {
  return (editor.toolbarItems ?? []).some(
    (item) => typeof item !== "string" && item.id === BUTTON_ID,
  );
}

/**
 * Puts the button on the toolbar, or takes it off, as `show` says. Cheap
 * when it is already as it should be: called after every update.
 */
export async function keepFormatButton(
  editor: FormattableEditor,
  show: boolean,
  hass: Pick<HomeAssistant, "callWS">,
  localize: () => Promise<LocalizeFunc>,
): Promise<void> {
  const call = (latestCalls.get(editor) ?? 0) + 1;
  latestCalls.set(editor, call);

  const wanted = show && wantsFormatButton(editor);
  if (wanted === hasButton(editor)) {
    return;
  }

  if (!wanted) {
    editor.toolbarItems = (editor.toolbarItems ?? []).filter(
      (item) => typeof item === "string" || item.id !== BUTTON_ID,
    );
    return;
  }

  // The icon first: without it there is no button, and no strings to load.
  const path = await loadIconPath();
  const translate = await localize();
  // The editor can have changed while the icon and the strings loaded. And
  // a newer call knows better, like one made after the user switched Spook
  // off: this one would put back what that one took off.
  if (
    latestCalls.get(editor) !== call ||
    hasButton(editor) ||
    !wantsFormatButton(editor)
  ) {
    return;
  }

  const label = translate(
    "component.spook.config_panel.code_editor.format.label",
  );
  editor.toolbarItems = [
    ...(editor.toolbarItems ?? []),
    {
      id: BUTTON_ID,
      path,
      label,
      tooltip: label,
      action: () => {
        formatEditor(editor, hass).catch(() => {
          // An older Spook, or a connection that went: nothing to format.
        });
      },
    },
  ];
}

/** Formats the text of the editor, as one change. */
export async function formatEditor(
  editor: FormattableEditor,
  hass: Pick<HomeAssistant, "callWS">,
): Promise<void> {
  const view = editor.codemirror;
  if (!view) {
    return;
  }

  const text: string = view.state.doc.toString();
  const answer = await formatTemplate(hass, text);

  // Typed on while Spook was asked: that text is not what was formatted.
  // Or the editor is no longer one to change, like while the form it sits
  // in saves.
  if (
    !answer.changed ||
    view.state.doc.toString() !== text ||
    editor.codemirror !== view ||
    !wantsFormatButton(editor)
  ) {
    return;
  }

  view.dispatch({
    changes: changedPart(text, answer.formatted),
    userEvent: "input.format",
  });
}

/**
 * The part of the text that changed: what both share at the start and the
 * end stays, so the cursor and the selection stay where they were there.
 */
export function changedPart(
  before: string,
  after: string,
): { from: number; to: number; insert: string } {
  let start = 0;
  const shortest = Math.min(before.length, after.length);
  while (start < shortest && before[start] === after[start]) {
    start++;
  }

  let end = 0;
  while (
    end < shortest - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    end++;
  }

  return {
    from: start,
    to: before.length - end,
    insert: after.slice(start, after.length - end),
  };
}
