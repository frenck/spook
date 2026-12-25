import { type CancellationToken, env, Uri, window } from "vscode";

import { t } from "../i18n.ts";
import type { Address } from "./home.ts";

// A long-lived access token is a JWT: three base64url parts.
const shape = /^[\w-]+\.[\w-]+\.[\w-]+$/;

// The fallback when sign-in in the browser cannot work. It never runs on its
// own: the person is told why, and has to choose it. The token is used for
// this session only, nothing stores it.
export async function manualToken(
  address: Address,
  message: string,
  options?: {
    confirmDestination: boolean;
    current: () => boolean;
    cancellation?: CancellationToken;
  },
): Promise<string | undefined> {
  const paste = { title: t("Paste Access Token") };
  const open = { title: t("Open Security Page") };
  const current = options?.current ?? (() => true);
  const choice = options?.confirmDestination
    ? await window.showWarningMessage(
        message,
        { modal: true, detail: address },
        paste,
        open,
      )
    : await window.showWarningMessage(message, paste, open);
  if (!choice || !current()) return;

  if (choice === open) {
    await env.openExternal(
      Uri.parse(new URL("profile/security", address).href),
    );
    if (!current()) return;
  }

  const token = await window.showInputBox(
    {
      title: options?.confirmDestination
        ? t("Home Assistant access token for {0}", address)
        : t("Home Assistant access token"),
      prompt: t(
        "Create a long-lived access token in your Home Assistant profile and paste it here. It is used for this session only and is never saved.",
      ),
      password: true,
      ignoreFocusOut: true,
      validateInput: (value) =>
        shape.test(value.trim())
          ? undefined
          : t("That does not look like an access token."),
    },
    options?.cancellation,
  );

  if (!current()) return;
  return token?.trim() || undefined;
}
