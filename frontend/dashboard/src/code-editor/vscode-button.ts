import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import type { SpookTemplate } from "@spook/shared/websocket/editor-handoff-template";
import type { SpookSavedDocument } from "@spook/shared/websocket/editor-saved-documents";
import {
  askWhereToOpen,
  savedDashboard,
  VSCODE_ICON,
  VSCODE_STRINGS,
} from "../open-in-vscode/dialog";
import type { FormattableEditor, ToolbarItem } from "./format-button";

const ID = "spook-open-vscode";

function host(element: Element) {
  const root = element.getRootNode();
  return root instanceof ShadowRoot ? root.host : undefined;
}

const isEditable = (editor: FormattableEditor): boolean =>
  editor.isConnected &&
  !editor.readOnly &&
  editor.hasToolbar !== false &&
  Boolean(editor.codemirror);

// The template tool. There is nothing saved there, so its text comes along.
const isTemplateTool = (editor: FormattableEditor): boolean =>
  editor.mode === "jinja2" &&
  isEditable(editor) &&
  host(editor)?.localName === "tools-template";

// Only the full YAML editor. A condition, card or template edited on the
// very same page has a different host. Never inspect the text of the draft.
function saved(editor: FormattableEditor): SpookSavedDocument | undefined {
  if (editor.mode !== "yaml" || !isEditable(editor)) return;
  const yaml = host(editor);
  if (yaml?.localName !== "ha-yaml-editor") return;
  const owner = host(yaml) as
    | (Element & {
        automationId?: string;
        scriptId?: string;
        lovelace?: { mode?: string; urlPath?: string };
      })
    | undefined;
  if (owner?.localName === "hui-editor") return savedDashboard(owner.lovelace);
  const route =
    /^\/config\/(automation|script)\/edit\/([a-zA-Z0-9_-]+)\/?$/.exec(
      location.pathname,
    );
  if (!route) return;
  const kind = route[1] as "automation" | "script";
  const key = route[2];
  if (
    owner?.localName === `ha-${kind}-editor` &&
    key === (kind === "automation" ? owner.automationId : owner.scriptId)
  )
    return { kind, key };
}

// What the button of this editor is about, without a look at any text.
const kindOf = (editor: FormattableEditor) =>
  isTemplateTool(editor) ? "template" : saved(editor)?.kind;

// What the button opens, with the text of the template tool as it is now.
function targetOf(
  editor: FormattableEditor,
): SpookSavedDocument | SpookTemplate | undefined {
  if (!isTemplateTool(editor)) return saved(editor);
  return { kind: "template", template: editor.codemirror.state.doc.toString() };
}

const buttons = new WeakMap<
  FormattableEditor,
  {
    view: unknown;
    route: string;
    item: ToolbarItem;
    dialog?: HTMLDialogElement;
  }
>();

export async function keepVSCodeButton(
  editor: FormattableEditor,
  show: boolean,
  hass: Pick<HomeAssistant, "callWS">,
  localize: () => Promise<LocalizeFunc>,
): Promise<void> {
  const old = buttons.get(editor);
  const items = editor.toolbarItems ?? [];
  const kind = show && kindOf(editor);
  const route = location.pathname;
  const view: unknown = editor.codemirror;
  if (
    old &&
    kind &&
    old.route === route &&
    old.view === view &&
    items.includes(old.item)
  )
    return;
  if (old) {
    old.dialog?.close();
    buttons.delete(editor);
    if (items.includes(old.item))
      editor.toolbarItems = items.filter((item) => item !== old.item);
  }
  if (!kind) return;

  const item: ToolbarItem = { id: ID, path: VSCODE_ICON, label: "" };
  const state = {
    view,
    route,
    item,
    dialog: undefined as HTMLDialogElement | undefined,
  };
  buttons.set(editor, state);
  const current = () =>
    buttons.get(editor) === state &&
    editor.codemirror === view &&
    route === location.pathname &&
    kindOf(editor) === kind;
  const translate = await localize();
  if (!current()) return;
  item.label = translate(VSCODE_STRINGS + "label");
  const text = translate(
    VSCODE_STRINGS + (kind === "template" ? "template" : "tooltip"),
  );
  item.tooltip = text;
  item.action = async (event) => {
    if (!event.isTrusted || !current() || state.dialog) return;
    const target = targetOf(editor);
    if (!target) return;
    await askWhereToOpen({
      hass,
      target,
      translate,
      text,
      current,
      onChange: (dialog) => {
        state.dialog = dialog;
      },
    });
  };
  editor.toolbarItems = [...(editor.toolbarItems ?? []), item];
}
