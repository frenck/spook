import {
  commands,
  Uri,
  window,
  workspace,
  type ExtensionContext,
} from "vscode";
import { AuthenticationError, connect, endpoint } from "./connection.ts";

function validateAddress(value: string) {
  try {
    endpoint(value);
    return undefined;
  } catch {
    return "Enter an HTTPS address or an HTTP loopback address without credentials, query or fragment.";
  }
}

async function checkCompatibility(context: ExtensionContext) {
  if (typeof WebSocket === "undefined") {
    await window.showErrorMessage(
      "This extension host lacks WebSocket support. Update your editor.",
    );
    return;
  }
  const address = await window.showInputBox({
    title: "Check Spook compatibility",
    prompt: "Home Assistant address",
    placeHolder: "https://home.example.com",
    validateInput: validateAddress,
  });
  if (!address) return;
  const url = endpoint(address);
  const token = await window.showInputBox({
    title: "Sign in to " + new URL(url).host,
    prompt: "Enter a long-lived access token for this check only.",
    password: true,
  });
  if (!token) return;
  const version: string = context.extension.packageJSON.version;
  try {
    const bytes = await workspace.fs.readFile(
      Uri.joinPath(context.extensionUri, "dist/contract.json"),
    );
    const contract = JSON.parse(new TextDecoder().decode(bytes));
    const { homeassistant, result } = await connect(
      new WebSocket(url),
      token,
      version,
      contract,
    );
    if (result.reason === null) {
      await window.showInformationMessage(
        `Compatible · Home Assistant ${homeassistant} · Spook ${result.version} · Extension ${version} · Protocol ${result.protocol}`,
      );
      return;
    }
    const guidance: Record<string, string> = {
      unauthorized: "Sign in with a Home Assistant administrator account.",
      home_assistant_too_old: "Update Home Assistant before using the editor.",
      client_too_old: "Update the Spook extension in VS Code.",
      server_too_old: "Update the Spook integration in Home Assistant.",
      unknown_command: "Check that Spook is installed, loaded and up to date.",
    };
    await window.showWarningMessage(
      guidance[result.reason] ??
        "Could not verify the editor protocol. Check your Spook installation.",
    );
  } catch (error) {
    await window.showErrorMessage(
      error instanceof AuthenticationError
        ? error.message
        : "Could not check compatibility. Check the Home Assistant address and connection.",
    );
  }
}

export function activate(context: ExtensionContext) {
  context.subscriptions.push(
    commands.registerCommand("spook.checkCompatibility", () =>
      checkCompatibility(context),
    ),
  );
}
