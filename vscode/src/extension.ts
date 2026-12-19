import { SetupRequired } from "./protocol/setup.ts";
import { offerSetup } from "./connection/setup.ts";
import {
  commands,
  StatusBarAlignment,
  Uri,
  window,
  workspace,
  type ExtensionContext,
} from "vscode";
import { Session, connectHome, type Remote } from "./connection/session.ts";
import { homeURL, type Home } from "./connection/home.ts";
import { manualAddress } from "./connection/address.ts";
import { documentChoices } from "./editor/document-picker.ts";
import { newCommand } from "./editor/create-editor.ts";
import { registerDocuments } from "./editor/documents.ts";
import type { DocumentKind } from "./editor/draft.ts";
import { editorAPI } from "./editor/api.ts";

type SignIn = (
  address: string,
  name?: string,
) => PromiseLike<string | undefined>;
type PickHome = () => Promise<Home | undefined>;

export function register(
  context: ExtensionContext,
  signIn: SignIn,
  pick: PickHome = async () => {
    const home = await manualAddress();
    return home ? { home } : undefined;
  },
) {
  const session = new Session(display);
  let pending: Promise<Remote | undefined> | undefined;
  const status = window.createStatusBarItem(
    "spook.connection",
    StatusBarAlignment.Left,
    90,
  );
  status.name = "Spook connection";
  status.command = "spook.connection";
  const version: string = context.extension.packageJSON.version;

  function details(remote: Remote) {
    const { client, home } = remote;
    return [
      home,
      `Home Assistant ${client.homeassistant} · Spook ${client.result.version} · Extension ${version} · Protocol ${client.result.protocol}`,
    ].join("\n");
  }

  function display(remote?: Remote) {
    updateLiveHome(remote);
    status.text = remote
      ? `$(remote) ${remote.name}`
      : "$(debug-disconnect) Spook: Disconnected";
    status.tooltip = remote ? details(remote) : "Connect to Home Assistant";
    status.show();
    void commands.executeCommand("setContext", "spook.connected", !!remote);
  }

  async function connect() {
    try {
      const selected = await pick();
      if (!selected) return;
      const home = homeURL(selected.home);
      if (typeof WebSocket === "undefined") {
        void window.showErrorMessage(
          "Update VS Code to an extension host with WebSocket support.",
        );
        return;
      }
      const token = await signIn(home, selected.name);
      if (!token) return;
      const bytes = await workspace.fs.readFile(
        Uri.joinPath(context.extensionUri, "dist/contract.json"),
      );
      const contract = JSON.parse(new TextDecoder().decode(bytes));
      while (true) {
        try {
          return await session.switchTo((closed) =>
            connectHome(home, token, version, contract, closed),
          );
        } catch (error) {
          if (!(error instanceof SetupRequired)) throw error;
          if (!(await offerSetup(home, error.issue))) return;
        }
      }
    } catch (error) {
      const message =
        error instanceof Error &&
        "code" in error &&
        typeof error.code === "string"
          ? error.message
          : "Could not connect. Check the Home Assistant address and network.";
      void window.showErrorMessage(message);
      return;
    }
  }

  function select() {
    pending ??= connect().finally(() => {
      pending = undefined;
    });
    return pending;
  }

  async function choose(kind?: DocumentKind) {
    const remote = session.current ?? (await select());
    if (!remote) return;
    const { items, missing } = await documentChoices(remote, kind);
    if (session.current !== remote) return;
    if (missing.length) {
      void window.showWarningMessage(
        `Could not list ${missing.join(", ")} on ${remote.name}.`,
      );
      if (!items.length) return;
    }
    if (!items.length) {
      void window.showInformationMessage(
        `No ${kind ? kind + "s" : "documents"} found in ${remote.name}.`,
      );
      return;
    }
    const title = kind ? kind[0].toUpperCase() + kind.slice(1) : "Document";
    const selected = await window.showQuickPick(items, {
      title: `Open ${title} · ${remote.name} (${new URL(remote.home).host})`,
      placeHolder: !kind
        ? "Search by name, type, entity ID or dashboard path"
        : kind === "dashboard"
          ? "Search by title or URL path"
          : "Search by name or entity ID",
      matchOnDescription: true,
    });
    if (!selected || session.current !== remote) return;
    const { documentKind, id } = selected;
    if (!id) {
      await commands.executeCommand(newCommand(documentKind));
      return;
    }
    return { home: remote.home, ref: { kind: documentKind, id } };
  }

  async function menu() {
    if (!session.current) {
      await select();
      return;
    }
    const remote = session.current;
    const action = await window.showQuickPick(
      [
        { label: "$(search) Open…", command: "spook.openDocument" },
        {
          label: "$(file-code) Open Automation…",
          command: "spook.openAutomation",
        },
        { label: "$(file-code) Open Script…", command: "spook.openScript" },
        {
          label: "$(dashboard) Open Dashboard…",
          command: "spook.openDashboard",
        },
        { label: "$(arrow-swap) Switch Home…", command: "spook.connect" },
        { label: "$(info) Connection Details", command: "spook.details" },
        {
          label: "$(debug-disconnect) Disconnect",
          command: "spook.disconnect",
        },
      ],
      { title: `${remote.name} · ${remote.home}` },
    );
    if (action && session.current === remote)
      await commands.executeCommand(action.command);
  }

  context.subscriptions.push(
    status,
    { dispose: () => session.current?.client.close() },
    commands.registerCommand("spook.connection", menu),
    commands.registerCommand("spook.connect", async () => {
      await select();
    }),
    commands.registerCommand("spook.disconnect", () => session.disconnect()),
    commands.registerCommand("spook.details", () => {
      if (session.current)
        void window.showInformationMessage(session.current.name, {
          modal: true,
          detail: details(session.current),
        });
    }),
    commands.registerCommand("spook.checkCompatibility", async () => {
      const remote = await select();
      if (remote)
        void window.showInformationMessage(
          `Compatible · ${details(remote).replace("\n", " · ")}`,
        );
    }),
  );
  const updateLiveHome = registerDocuments(
    context,
    editorAPI(() => session.current, choose),
    select,
  );
  return (home: string) => session.disconnect(home);
}

export function activate(context: ExtensionContext) {
  register(context, (address) =>
    window.showInputBox({
      title: "Sign in to " + new URL(address).host,
      prompt: "Enter a long-lived access token for this connection only.",
      password: true,
    }),
  );
}
