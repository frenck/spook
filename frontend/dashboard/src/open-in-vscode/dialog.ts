/**
 * The dialog of Open in VS Code: which app, or which window of VS Code for
 * the Web. The button in the YAML editor and the template tool, and the line
 * in the menus of Home Assistant share it. Spook's panel has one of its own:
 * see `@spook/shared/vscode`.
 */
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import {
  askForVSCode,
  isExpired,
  openVSCodeForTheWeb,
  VSCODE_APPS,
  vscodeAddress,
} from "@spook/shared/vscode";
import type { SpookTemplate } from "@spook/shared/websocket/editor-handoff-template";
import type { SpookSavedDocument } from "@spook/shared/websocket/editor-saved-documents";
import { sendSpookHandoff } from "@spook/shared/websocket/editor-web-send";

/** Where the strings of Open in VS Code are. */
export const VSCODE_STRINGS =
  "component.spook.config_panel.code_editor.vscode.";

/** mdi:microsoft-visual-studio-code, in a 24 × 24 view box. */
export const VSCODE_ICON =
  "M17 16.47V7.39l-6 4.54M2.22 9.19a.86.86 0 0 1-.02-1.15l1.2-1.11c.2-.18.69-.26 1.05 0l3.42 2.61l7.93-7.25c.32-.32.87-.45 1.5-.12l4 1.91c.36.21.7.54.7 1.15v13.5c0 .4-.29.83-.6 1l-4.4 2.1c-.32.13-.92.01-1.13-.2l-8.02-7.3l-3.4 2.6c-.38.26-.85.19-1.05 0l-1.2-1.1c-.32-.33-.28-.87.05-1.2l3-2.7";

/**
 * The document of the dashboard in the address bar. None for one that is
 * generated or written in YAML.
 */
export function savedDashboard(
  lovelace: { mode?: string; urlPath?: string | null } | undefined,
): SpookSavedDocument | undefined {
  const key = location.pathname.split("/")[1];
  if (
    /^[a-z0-9_-]+$/.test(key) &&
    lovelace?.mode === "storage" &&
    lovelace.urlPath === key
  )
    return { kind: "dashboard", key };
}

export interface VSCodeDialogOptions {
  hass: Pick<HomeAssistant, "callWS">;
  target: SpookSavedDocument | SpookTemplate;
  translate: LocalizeFunc;
  /** What it says while there is something to choose. */
  text: string;
  /** Whether the page still is what it was opened from. */
  current: () => boolean;
  /** Called with the dialog once it is there, and when it is gone. */
  onChange: (dialog: HTMLDialogElement | undefined) => void;
}

/** Shows it, and resolves once there is something to choose, or it failed. */
export async function askWhereToOpen({
  hass,
  target,
  translate,
  text,
  current,
  onChange,
}: VSCodeDialogOptions): Promise<void> {
  const label = translate(VSCODE_STRINGS + "label");
  const dialog = document.createElement("dialog");
  onChange(dialog);
  dialog.style.cssText =
    "color:var(--primary-text-color);background:var(--card-background-color,Canvas);border:none;border-radius:16px;padding:24px;max-height:75vh;overflow:auto;max-width:min(24rem,75vw)";
  dialog.setAttribute("aria-label", label);
  dialog.onclose = () => {
    dialog.remove();
    onChange(undefined);
  };
  const message = document.createElement("p");
  message.setAttribute("role", "status");
  message.textContent = text;
  const close = document.createElement("button");
  close.textContent = translate(VSCODE_STRINGS + "close");
  close.onclick = () => dialog.close();
  dialog.append(message, close);
  document.body.append(dialog);
  dialog.showModal();
  // A second, explicit click keeps the external protocol launch inside
  // a user gesture even when the websocket takes a while to answer.
  try {
    const handoff = await askForVSCode(hass, target);
    if (!current() || !dialog.open) {
      dialog.close();
      return;
    }
    const choices = document.createElement("div");
    close.before(choices);
    const choice = (name: string, select: () => void) => {
      const button = document.createElement("button");
      button.style.cssText =
        "display:block;width:100%;margin-bottom:12px;padding:10px;border:none;border-radius:8px;font:inherit;cursor:pointer;background:var(--primary-color);color:var(--text-primary-color)";
      button.textContent = name;
      button.onclick = (click) => {
        if (!click.isTrusted || !dialog.open || !choices.isConnected) return;
        if (!current()) {
          dialog.close();
          return;
        }
        // Consume the choice before a send can yield to another click.
        choices.remove();
        if (isExpired(handoff)) {
          message.textContent = translate(VSCODE_STRINGS + "error");
          return;
        }
        select();
      };
      choices.append(button);
    };
    for (const app of VSCODE_APPS) {
      const name =
        app === "vscode" ? label : translate(VSCODE_STRINGS + "insiders");
      choice(name, () => {
        dialog.close();
        location.assign(vscodeAddress(app, handoff));
      });
    }
    const web = translate(VSCODE_STRINGS + "web");
    if (!handoff.windows.length) {
      const hint = document.createElement("p");
      hint.textContent = translate(VSCODE_STRINGS + "web_hint");
      choices.append(hint);
      choice(web, () => {
        dialog.close();
        openVSCodeForTheWeb();
      });
      return;
    }
    const send = async (session: string) => {
      try {
        await sendSpookHandoff(hass, session, handoff.ticket);
        message.textContent = translate(VSCODE_STRINGS + "sent");
      } catch {
        message.textContent = translate(VSCODE_STRINGS + "error");
      }
    };
    for (const session of handoff.windows)
      choice(`${web} (${session})`, () => void send(session));
  } catch {
    message.textContent = translate(VSCODE_STRINGS + "error");
  }
}
