import { watchMcp } from "./availability.ts";
import type { McpStatus } from "./status.ts";
import * as vscode from "vscode";
import {
  commands,
  EventEmitter,
  Uri,
  workspace,
  type CancellationToken,
  type Disposable,
  type Event,
  type ExtensionContext,
} from "vscode";
import { studioHome } from "../home.ts";
import type { Remote } from "../session.ts";
import { mcpAddress, mentionsEndpoint } from "./endpoint.ts";

// Declared under contributes.mcpServerDefinitionProviders in package.json.
export const mcpProviderId = "spook.homeAssistant";

// Application scope, so a workspace cannot turn it on against the user's wish.
const setting = "spook.mcp";

// The MCP API arrived in VS Code 1.101, the extension supports 1.100. Its
// types are not available, so describe the part we use ourselves.
type Definition = { readonly uri: Uri };

type Provider = {
  onDidChangeMcpServerDefinitions: Event<void>;
  provideMcpServerDefinitions(token?: CancellationToken): Promise<Definition[]>;
  resolveMcpServerDefinition(
    server: Definition,
    token?: CancellationToken,
  ): Promise<Definition | undefined>;
};

type McpAPI = {
  register(provider: Provider): Disposable;
  definition(label: string, uri: Uri, version: string): Definition;
};

function mcpAPI(): McpAPI | undefined {
  const api = vscode as unknown as {
    lm?: {
      registerMcpServerDefinitionProvider?: (
        id: string,
        provider: Provider,
      ) => Disposable;
    };
    McpHttpServerDefinition?: new (
      label: string,
      uri: Uri,
      headers?: Record<string, string>,
      version?: string,
    ) => Definition;
  };
  const register = api.lm?.registerMcpServerDefinitionProvider;
  const Http = api.McpHttpServerDefinition;
  if (typeof register !== "function" || typeof Http !== "function") return;

  return {
    // No headers: VS Code signs in to Home Assistant by itself, with its own
    // OAuth flow. The connection of this extension never leaves the editor.
    register: (provider) => register.call(api.lm, mcpProviderId, provider),
    definition: (label, uri, version) =>
      new Http(label, uri, undefined, version),
  };
}

// Offer the MCP server of the connected home to the agents of VS Code, unless
// the user turned that off. Returns what to call when the connection changes.
export function registerMcp(
  context: ExtensionContext,
  current: () => Remote | undefined,
) {
  const api = mcpAPI();
  const changed = new EventEmitter<void>();
  let offered: Remote | undefined;
  let evaluation: Promise<Definition[]> | undefined;
  let watching: Remote | undefined;
  let stop: (() => void) | undefined;
  let loaded: boolean | undefined;
  let registered = false;
  let disposed = false;

  function enabled() {
    return workspace.getConfiguration(setting).get<boolean>("enabled", true);
  }

  // Look in the places we can read for a server somebody added by hand.
  async function configured(endpoint: string) {
    const texts = [
      JSON.stringify(workspace.getConfiguration("mcp").get("servers") ?? ""),
    ];
    for (const folder of workspace.workspaceFolders ?? []) {
      try {
        const bytes = await workspace.fs.readFile(
          Uri.joinPath(folder.uri, ".vscode", "mcp.json"),
        );
        texts.push(new TextDecoder().decode(bytes));
      } catch {
        // No file, or one we cannot read. Nothing to compare against.
      }
    }
    return texts.some((text) => mentionsEndpoint(text, endpoint));
  }

  async function availability(): Promise<{ status: McpStatus; url?: string }> {
    const remote = offered;
    if (!registered) return { status: "unsupported" };
    if (!enabled()) return { status: "disabled" };
    if (!workspace.isTrusted) return { status: "untrusted" };
    if (!remote || disposed) return { status: "failed" };
    if (loaded === false) return { status: "missing" };
    const home =
      remote.home === studioHome
        ? workspace.getConfiguration("spook.studio").get<string>("browserUrl")
        : remote.home;
    if (!home) return { status: "studio" };
    const address = mcpAddress(home, remote.client.homeassistant);
    if ("skipped" in address) return { status: address.skipped };
    if (await configured(address.url)) return { status: "duplicate" };
    if (offered !== remote || disposed || !enabled() || !workspace.isTrusted)
      return { status: "failed" };
    return { status: "offered", url: address.url };
  }

  async function evaluate(): Promise<Definition[]> {
    const remote = offered;
    const { url } = await availability();
    if (
      !url ||
      !api ||
      !remote ||
      offered !== remote ||
      disposed ||
      loaded === false
    )
      return [];
    return [
      api.definition(
        `Home Assistant: ${remote.name}`,
        Uri.parse(url),
        `${remote.client.homeassistant}+${remote.client.result.version}`,
      ),
    ];
  }

  function definitions() {
    return (evaluation ??= evaluate().catch(() => []));
  }

  function publish() {
    if (disposed) return;
    const next =
      registered && enabled() && workspace.isTrusted ? offered : undefined;
    if (next !== watching) {
      stop?.();
      watching = next;
      stop = next?.client.subscribe
        ? watchMcp(next, (value) => {
            if (loaded === value || watching !== next) return;
            loaded = value;
            publish();
          })
        : undefined;
    }
    evaluation = undefined;
    changed.fire();

    const latest = definitions();
    void latest.then((found) => {
      if (disposed || latest !== evaluation) return;
      void commands.executeCommand(
        "setContext",
        "spook.mcpEnabled",
        !!found.length,
      );
    });
  }

  const subscriptions: Disposable[] = [changed];

  if (api) {
    try {
      subscriptions.push(
        api.register({
          onDidChangeMcpServerDefinitions: changed.event,
          provideMcpServerDefinitions: () => definitions(),
          // Runs when VS Code is about to start the server, after the user
          // approved it. Refuse when the connection is not the one we offered.
          async resolveMcpServerDefinition(server) {
            if (!offered || current() !== offered) return;
            const found = await evaluate().catch(() => []);
            return found.some(
              (definition) =>
                definition.uri.toString() === server.uri.toString(),
            )
              ? server
              : undefined;
          },
        }),
        workspace.onDidChangeConfiguration((event) => {
          if (
            event.affectsConfiguration(`${setting}.enabled`) ||
            event.affectsConfiguration("spook.studio.browserUrl") ||
            event.affectsConfiguration("mcp.servers")
          )
            publish();
        }),
        workspace.onDidGrantWorkspaceTrust(publish),
      );
      registered = true;
    } catch {
      // Some VS Code distributions expose the API but disable its use.
      registered = false;
    }
  }

  context.subscriptions.push(...subscriptions, {
    dispose() {
      disposed = true;
      stop?.();
      offered = undefined;
      void commands.executeCommand("setContext", "spook.mcpEnabled", false);
    },
  });

  void commands.executeCommand("setContext", "spook.mcpEnabled", false);

  function update(remote?: Remote) {
    if (offered === remote) return;
    offered = remote;
    loaded = remote?.mcpServer;
    publish();
  }
  async function status(): Promise<McpStatus> {
    try {
      return (await availability()).status;
    } catch {
      return "failed";
    }
  }
  return { update, status };
}
