import { t } from "../i18n.ts";
import { SignInProblem } from "./problem.ts";

// The editor decides where the browser comes back to after Home Assistant
// asked for a login. Home Assistant only hands out the authorization code when
// the redirect address shares its origin with the client_id. So the origin of
// the editor's own callback address becomes the client_id, and nothing has to
// be hosted or fetched. Everything we cannot use is refused before the
// browser opens.

export type Callback = { redirectUri: string; clientId: string };

// Home Assistant refuses a longer redirect_uri.
const maxLength = 2048;

const unsuitable = (reason: string) =>
  new SignInProblem("unsuitable_callback", reason);

export function callbackFor(resolved: string, extensionId: string): Callback {
  let url: URL;
  try {
    url = new URL(resolved);
  } catch {
    throw unsuitable(t("This editor gave no usable callback address."));
  }

  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  const secure = url.protocol === "https:";

  // A vscode:// address comes back unchanged when the editor has no way to
  // receive a browser callback, like the desktop app. Plain http is only fine
  // for a development server on this machine.
  if (!secure && !(url.protocol === "http:" && loopback)) {
    throw unsuitable(
      t("This editor cannot receive a callback from your browser."),
    );
  }

  if (url.username || url.password) {
    throw unsuitable(
      t("The callback address of this editor contains credentials."),
    );
  }

  // A fragment is not allowed in a redirect address, and would never reach us.
  if (url.hash) {
    throw unsuitable(
      t("The callback address of this editor contains a fragment."),
    );
  }

  // Home Assistant rejects an IP address as client_id, except the loopback one.
  const address =
    /^\d{1,3}(\.\d{1,3}){3}$/.test(url.hostname) ||
    url.hostname.startsWith("[");
  if (address && !loopback) {
    throw unsuitable(
      t("The callback address of this editor is a bare IP address."),
    );
  }

  if (resolved.length > maxLength) {
    throw unsuitable(t("The callback address of this editor is too long."));
  }

  // The standard web callback names the extension it is meant for. If it names
  // another one, it would not come back to us.
  const authority = url.searchParams.get("vscode-authority");
  if (
    authority !== null &&
    authority.toLowerCase() !== extensionId.toLowerCase()
  ) {
    throw unsuitable(
      t("The callback address of this editor is for another extension."),
    );
  }

  return { redirectUri: resolved, clientId: url.origin + "/" };
}
