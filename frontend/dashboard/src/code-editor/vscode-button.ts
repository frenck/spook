import { referralLink } from "@spook/shared/referral";
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import type { FormattableEditor, ToolbarItem } from "./format-button";

const ID = "spook-open-vscode";
const strings = "component.spook.config_panel.code_editor.vscode.";
// mdi:microsoft-visual-studio-code, in the toolbar’s 24 × 24 view box.
const path =
  "M17 16.47V7.39l-6 4.54M2.22 9.19a.86.86 0 0 1-.02-1.15l1.2-1.11c.2-.18.69-.26 1.05 0l3.42 2.61l7.93-7.25c.32-.32.87-.45 1.5-.12l4 1.91c.36.21.7.54.7 1.15v13.5c0 .4-.29.83-.6 1l-4.4 2.1c-.32.13-.92.01-1.13-.2l-8.02-7.3l-3.4 2.6c-.38.26-.85.19-1.05 0l-1.2-1.1c-.32-.33-.28-.87.05-1.2l3-2.7";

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
      "color:var(--primary-text-color);background:var(--card-background-color,Canvas);border:none;border-radius:16px;padding:24px;max-height:75vh;overflow:auto;max-width:min(24rem,75vw)";
    dialog.setAttribute("aria-label", item.label);
    dialog.onclose = () => {
      dialog.remove();
      state.dialog = undefined;
    };
    const message = document.createElement("p");
    message.setAttribute("role", "status");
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
      const expires = Date.now() + 60_000;
      const { ticket, sessions } = await hass.callWS<{
        ticket: unknown;
        sessions?: unknown;
      }>({
        type: "spook/editor/handoff",
        ...target,
      });
      if (!current() || !dialog.open) {
        dialog.close();
        return;
      }
      if (typeof ticket !== "string" || !/^[a-f0-9]{48}$/.test(ticket))
        throw new Error("Invalid ticket");
      const choices = document.createElement("div");
      close.before(choices);
      const choice = (label: string, select: () => void) => {
        const button = document.createElement("button");
        button.style.cssText =
          "display:block;width:100%;margin-bottom:12px;padding:10px;border:none;border-radius:8px;font:inherit;cursor:pointer;background:var(--primary-color);color:var(--text-primary-color)";
        button.textContent = label;
        button.onclick = (click) => {
          if (!click.isTrusted || !dialog.open || !choices.isConnected) return;
          if (!current()) {
            dialog.close();
            return;
          }
          // Consume the choice before a send can yield to another click.
          choices.remove();
          if (Date.now() >= expires) {
            message.textContent = translate(strings + "error");
            return;
          }
          select();
        };
        choices.append(button);
      };
      for (const scheme of ["vscode", "vscode-insiders"]) {
        const label =
          scheme === "vscode" ? item.label : translate(strings + "insiders");
        choice(label, () => {
          dialog.close();
          location.assign(`${scheme}://frenck.spook/open?ticket=${ticket}`);
        });
      }
      const windows = new Set<string>();
      if (Array.isArray(sessions)) {
        for (const code of sessions) {
          if (typeof code === "string" && /^[a-f0-9]{12}$/.test(code))
            windows.add(code);
        }
      }
      const web = translate(strings + "web");
      if (!windows.size) {
        const hint = document.createElement("p");
        hint.textContent = translate(strings + "web_hint");
        choices.append(hint);
        choice(web, () => {
          dialog.close();
          window.open(
            referralLink("https://vscode.dev/"),
            "_blank",
            "noopener,noreferrer",
          );
        });
        return;
      }
      const send = async (session: string) => {
        try {
          await hass.callWS({ type: "spook/editor/web_send", session, ticket });
          message.textContent = translate(strings + "sent");
        } catch {
          message.textContent = translate(strings + "error");
        }
      };
      for (const session of windows)
        choice(`${web} (${session})`, () => void send(session));
    } catch {
      message.textContent = translate(strings + "error");
    }
  };
  editor.toolbarItems = [...(editor.toolbarItems ?? []), item];
}
