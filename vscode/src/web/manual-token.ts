import { env, Uri, window } from "vscode";

const paste = "Paste Access Token";
const open = "Open Security Page";

// A long-lived access token is a JWT: three base64url parts.
const shape = /^[\w-]+\.[\w-]+\.[\w-]+$/;

// The fallback when sign-in in the browser cannot work. It never runs on its
// own: the person is told why, and has to choose it. The token is used for
// this session only, nothing stores it.
export async function manualToken(
  home: string,
  reason: string,
): Promise<string | undefined> {
  const choice = await window.showWarningMessage(
    `Sign-in in the browser did not work. ${reason}`,
    paste,
    open,
  );
  if (!choice) return;

  if (choice === open) {
    await env.openExternal(Uri.parse(new URL("profile/security", home).href));
  }

  const token = await window.showInputBox({
    title: "Home Assistant access token",
    prompt:
      "Create a long-lived access token in your Home Assistant profile and paste it here. It is used for this session only and is never saved.",
    password: true,
    ignoreFocusOut: true,
    validateInput: (value) =>
      shape.test(value.trim())
        ? undefined
        : "That does not look like an access token.",
  });

  return token?.trim() || undefined;
}
