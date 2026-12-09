/**
 * The Problems button, on the toolbar of a code editor with something to
 * say. Every diagnostic counts, Home Assistant's YAML error too, not only
 * Spook's.
 *
 * Selected, it opens CodeMirror's lint panel: every problem in a list, and
 * a selected one takes the cursor there. Home Assistant does not export the
 * command that opens it, but binds it in `lintKeymap`, which it does
 * export. The command that closes it is in no export: the panel closes
 * with its own close button, or Escape.
 *
 * At zero there is no button: a button that says "nothing" on every
 * editor is noise. The count is in its label, the tooltip, since a toolbar
 * item of Home Assistant's has no room for a number of its own.
 *
 * Like the Format button, it is an item of `toolbarItems`, after the page's
 * own, and comes back when the page hands the editor new ones.
 */
import type { LocalizeFunc } from "@spook/shared/hass";
import type { CustomIcon } from "../icon-loader";
import type { FormattableEditor, ToolbarItem } from "./format-button";

/* eslint-disable @typescript-eslint/no-explicit-any -- CodeMirror is Home
   Assistant's copy, and its types are not ours to import. */

export interface ProblemsEditor extends FormattableEditor {
  _loadedCodeMirror?: any;
}

export const BUTTON_ID = "spook-problems";
const ICON = "format-list-bulleted-alert";

// The key `@codemirror/lint` binds `openLintPanel` to.
const OPEN_LINT_PANEL_KEY = "Mod-Shift-m";

// The count each button on a toolbar says, so an update that changes
// nothing is cheap: no strings to load, no new toolbar.
const shownCounts = new WeakMap<ToolbarItem, number>();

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

/** CodeMirror's `openLintPanel`, from the key Home Assistant binds it to. */
export function lintPanelOpener(
  codemirror: any,
): ((view: any) => boolean) | undefined {
  const keymap = codemirror?.lintKeymap;
  if (!Array.isArray(keymap)) {
    return undefined;
  }

  const run = keymap.find(
    (binding: any) => binding?.key === OPEN_LINT_PANEL_KEY,
  )?.run;
  return typeof run === "function" ? run : undefined;
}

/** Whether the editor can show the button, problems or not. */
export function wantsProblemsButton(editor: ProblemsEditor): boolean {
  return (
    editor.hasToolbar !== false &&
    Boolean(editor.codemirror) &&
    Boolean(lintPanelOpener(editor._loadedCodeMirror))
  );
}

function buttonOf(editor: ProblemsEditor): ToolbarItem | undefined {
  return (editor.toolbarItems ?? []).find(
    (item): item is ToolbarItem =>
      typeof item !== "string" && item.id === BUTTON_ID,
  );
}

function shownCount(button: ToolbarItem | undefined): number | undefined {
  return button && shownCounts.get(button);
}

/**
 * Puts the button on the toolbar with the count, or takes it off, as
 * `show` and the count say. Cheap when it is already as it should be:
 * called after every update, and after every change of the diagnostics.
 */
export async function keepProblemsButton(
  editor: ProblemsEditor,
  show: boolean,
  countProblems: () => number,
  localize: () => Promise<LocalizeFunc>,
): Promise<void> {
  const call = (latestCalls.get(editor) ?? 0) + 1;
  latestCalls.set(editor, call);

  const count = countProblems();
  const wanted = show && count > 0 && wantsProblemsButton(editor);
  const button = buttonOf(editor);
  if (wanted ? shownCount(button) === count : !button) {
    return;
  }

  if (!wanted) {
    editor.toolbarItems = (editor.toolbarItems ?? []).filter(
      (item) => item !== button,
    );
    return;
  }

  // The icon first: without it there is no button, and no strings to load.
  const path = await loadIconPath();
  const translate = await localize();

  // A newer call knows better, like one made after the user switched Spook
  // off: this one would put back what that one took off.
  if (latestCalls.get(editor) !== call) {
    return;
  }

  // The editor, and its problems, can have changed while the icon and the
  // strings loaded. Counted again: an older call that ends last would put
  // back an old count. Down to zero, the change that took it there called
  // this again, and that call takes the button off.
  const latest = countProblems();
  const current = buttonOf(editor);
  if (
    !latest ||
    shownCount(current) === latest ||
    !wantsProblemsButton(editor)
  ) {
    return;
  }

  const label = translate(
    "component.spook.config_panel.code_editor.problems.label",
    { count: latest },
  );
  const next: ToolbarItem = {
    id: BUTTON_ID,
    path,
    label,
    tooltip: label,
    action: () => openProblems(editor),
  };
  shownCounts.set(next, latest);

  // A new count takes the place of the old one: the button stays where it
  // is, next to the Format button and the page's own.
  const items = editor.toolbarItems ?? [];
  editor.toolbarItems = current
    ? items.map((item) => (item === current ? next : item))
    : [...items, next];
}

/** Opens the lint panel of the editor, and puts the focus in it. */
export function openProblems(editor: ProblemsEditor): void {
  const view = editor.codemirror;
  const open = lintPanelOpener(editor._loadedCodeMirror);
  if (view && open) {
    open(view);
  }
}
