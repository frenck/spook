import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import type { FormattableEditor, ToolbarItem } from "./format-button";

const ID = "spook-open-vscode";
const strings = "component.spook.config_panel.code_editor.vscode.";
// An editor window with an arrow pointing out of it.
const path =
  "M3 4H12V6H5V19H18V12H20V21H3ZM14 3H22V11H20V6.4L11 15.4L9.6 14L18.6 5H14Z";

function host(element: Element) {
  const root = element.getRootNode();
  return root instanceof ShadowRoot ? root.host : undefined;
}

// Only the full YAML editor. A condition, card or template edited on the
// very same page has a different host. Never inspect the text of the draft.
function saved(editor: FormattableEditor) {
  if (
    !editor.isConnected ||
    editor.mode !== "yaml" ||
    editor.readOnly ||
    editor.hasToolbar === false ||
    !editor.codemirror
  )
    return;
  const yaml = host(editor);
  if (yaml?.localName !== "ha-yaml-editor") return;
  const owner = host(yaml) as
    | (Element & {
        automationId?: string;
        scriptId?: string;
        lovelace?: { mode?: string; urlPath?: string };
      })
    | undefined;
  if (owner?.localName === "hui-editor") {
    const key = location.pathname.split("/")[1];
    if (
      /^[a-z0-9_-]+$/.test(key) &&
      owner.lovelace?.mode === "storage" &&
      owner.lovelace.urlPath === key
    )
      return { kind: "dashboard", key };
    return;
  }
  const route =
    /^\/config\/(automation|script)\/edit\/([a-zA-Z0-9_-]+)\/?$/.exec(
      location.pathname,
    );
  if (!route) return;
  const [, kind, key] = route;
  if (
    owner?.localName === `ha-${kind}-editor` &&
    key === (kind === "automation" ? owner.automationId : owner.scriptId)
  )
    return { kind, key };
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
  const target = show && saved(editor);
  const route = location.pathname;
  const view: unknown = editor.codemirror;
  if (
    old &&
    target &&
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
  if (!target) return;

  const item: ToolbarItem = { id: ID, path, label: "" };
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
    saved(editor)?.kind === target.kind;
  const translate = await localize();
  if (!current()) return;
  item.label = translate(strings + "label");
  item.tooltip = translate(strings + "tooltip");
  item.action = async (event) => {
    if (!event.isTrusted || !current() || state.dialog) return;
    const dialog = document.createElement("dialog");
    state.dialog = dialog;
    dialog.style.cssText =
      "color:var(--primary-text-color);background:var(--card-background-color,Canvas);border:none;border-radius:16px;padding:24px;max-width:min(24rem,75vw)";
    dialog.setAttribute("aria-label", item.label);
    dialog.onclose = () => {
      dialog.remove();
      state.dialog = undefined;
    };
    const message = document.createElement("p");
    message.textContent = item.tooltip ?? item.label;
    const close = document.createElement("button");
    close.textContent = translate(strings + "close");
    close.onclick = () => dialog.close();
    dialog.append(message, close);
    document.body.append(dialog);
    dialog.showModal();
    // A second, explicit click keeps the external protocol launch inside
    // a user gesture even when the websocket takes a while to answer.
    try {
      const { ticket } = await hass.callWS<{ ticket: unknown }>({
        type: "spook/editor/handoff",
        ...target,
      });
      if (!current() || !dialog.open) {
        dialog.close();
        return;
      }
      if (typeof ticket !== "string" || !/^[a-f0-9]{48}$/.test(ticket))
        throw new Error("Invalid ticket");
      for (const scheme of ["vscode", "vscode-insiders"]) {
        const button = document.createElement("button");
        button.style.cssText =
          "display:block;width:100%;margin-bottom:12px;padding:10px;border:none;border-radius:8px;font:inherit;cursor:pointer;background:var(--primary-color);color:var(--text-primary-color)";
        button.textContent =
          scheme === "vscode" ? item.label : translate(strings + "insiders");
        button.onclick = (click) => {
          if (!click.isTrusted || !dialog.open) return;
          dialog.close();
          if (current())
            location.assign(`${scheme}://frenck.spook/open?ticket=${ticket}`);
        };
        close.before(button);
      }
    } catch {
      message.textContent = translate(strings + "error");
    }
  };
  editor.toolbarItems = [...(editor.toolbarItems ?? []), item];
}
