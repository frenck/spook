import { t } from "../i18n.ts";
import { commands, window, workspace } from "vscode";
import { entityLink, type Destination } from "./entity-link.ts";
import { browserHome } from "./browser.ts";
import { studioHome } from "./home.ts";
import type { Remote } from "./session.ts";

const open = "workbench.action.browser.open";

function idle() {
  return (
    workspace.getConfiguration("spook.browser").get("openOnConnect", true) &&
    window.tabGroups.all.every((group) =>
      group.tabs.every((tab) => {
        const input = tab.input;
        return (
          !tab.isDirty &&
          !!input &&
          typeof input === "object" &&
          "viewType" in input &&
          typeof input.viewType === "string" &&
          /^(mainThreadWebview-)?spook\.welcome$/.test(input.viewType)
        );
      }),
    )
  );
}

function hex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

type Page = "repairs" | "logs" | { kind: Destination; id: string };

// Send only a digest over the socket. The short-lived proof stays in a
// fragment until the same-origin landing page consumes it once.
async function browserAddress(
  remote: Remote,
  base: string,
  destination: string,
  page?: Page,
) {
  const { origin, pathname } = new URL(base);
  if (remote.home === studioHome || pathname !== "/") return destination;
  try {
    const proof = hex(crypto.getRandomValues(new Uint8Array(32)));
    const digest = hex(
      new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(proof)),
      ),
    );
    if (
      (await remote.client.request("spook/editor/browser", {
        origin,
        digest,
      })) === true
    )
      return new URL(
        "api/spook/editor/browser" +
          (page
            ? "?page=" + (typeof page === "string" ? page : page.kind)
            : "") +
          "#" +
          proof +
          (typeof page === "object" ? "&" + page.id : ""),
        base,
      ).href;
  } catch {
    // Older integrations and non-OAuth sessions use ordinary browser login.
  }
  return destination;
}

export async function openTab(
  remote: Remote,
  current: () => boolean,
  page?: Page,
  resolvedBase?: string,
) {
  const valid = () => current() && workspace.isTrusted;
  if (!valid()) return false;
  try {
    if (!(await commands.getCommands(true)).includes(open) || !valid())
      return false;
    const base = resolvedBase ?? (await browserHome(remote.home));
    if (!base || !valid() || new URL(base).hostname.endsWith(".invalid"))
      return false;
    const destination =
      typeof page === "object"
        ? entityLink(base, page.kind, page.id)
        : page
          ? new URL("config/" + page, base).href
          : base;
    const address = await browserAddress(remote, base, destination, page);
    if (!valid()) return false;
    await commands.executeCommand(open, {
      url: address,
      reuseUrlFilter: destination,
    });
    return true;
  } catch {
    // Older builds and managed installations may lack the browser command.
    return false;
  }
}

export async function openHomeTab(
  remote: Remote,
  current: () => Remote | undefined,
  automatic = false,
) {
  const valid = () => current() === remote && workspace.isTrusted;
  if (automatic && remote.home === studioHome) return;
  if (await openTab(remote, () => valid() && (!automatic || idle()))) return;
  if (automatic || !valid()) return;
  const external = t("Open in External Browser");
  if (
    (await window.showInformationMessage(
      t("Could not open Home Assistant in VS Code’s integrated browser."),
      external,
    )) === external &&
    valid()
  )
    await commands.executeCommand("spook.openHome");
}
