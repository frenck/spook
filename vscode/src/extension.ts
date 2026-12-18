import type { Home } from "./discovery.ts";
import {
  commands,
  Uri,
  window,
  workspace,
  type ExtensionContext,
} from "vscode";
import {
  AuthenticationError,
  connect,
  endpoint,
  plainLAN,
} from "./connection.ts";

function validateAddress(value: string, desktop: boolean) {
  try {
    endpoint(value);
    if (!desktop && plainLAN(new URL(value)))
      return "Use HTTPS or a loopback address in the web editor.";
    return undefined;
  } catch {
    return "Enter an HTTPS address or a local HTTP address without credentials, query or fragment.";
  }
}

export function manualAddress(value = "", desktop = false) {
  return window.showInputBox({
    title: "Connect to Home Assistant",
    prompt: "Home Assistant address",
    value,
    placeHolder: "https://home.example.com",
    validateInput: (input) => validateAddress(input, desktop),
  });
}

type SignIn = (
  address: string,
  name?: string,
) => PromiseLike<string | undefined>;
type Pick = () => Promise<Home | undefined>;
async function checkCompatibility(
  context: ExtensionContext,
  signIn: SignIn,
  pick: Pick,
) {
  if (typeof WebSocket === "undefined") {
    void window.showErrorMessage(
      "This extension host lacks WebSocket support. Update your editor.",
    );
    return;
  }
  const selected = await pick();
  const address = selected?.home;
  if (!address) return;
  const url = endpoint(address);
  const version: string = context.extension.packageJSON.version;
  try {
    const token = await signIn(address, selected?.name);
    if (!token) return;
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
      void window.showInformationMessage(
        `Compatible · ${new URL(address).host} · Home Assistant ${homeassistant} · Spook ${result.version} · Extension ${version} · Protocol ${result.protocol}`,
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
    void window.showWarningMessage(
      guidance[result.reason] ??
        "Could not verify the editor protocol. Check your Spook installation.",
    );
  } catch (error) {
    void window.showErrorMessage(
      error instanceof AuthenticationError
        ? error.message
        : "Could not check compatibility. Check the Home Assistant address and connection.",
    );
  }
}

export function register(
  context: ExtensionContext,
  signIn: SignIn,
  pick: Pick = async () => {
    const home = await manualAddress();
    return home ? { home } : undefined;
  },
) {
  let busy = false;
  context.subscriptions.push(
    commands.registerCommand("spook.checkCompatibility", async () => {
      if (busy) return;
      busy = true;
      try {
        await checkCompatibility(context, signIn, pick);
      } finally {
        busy = false;
      }
    }),
  );
}

export function activate(context: ExtensionContext) {
  register(context, (address) =>
    window.showInputBox({
      title: "Sign in to " + new URL(address).host,
      prompt: "Enter a long-lived access token for this check only.",
      password: true,
    }),
  );
}
