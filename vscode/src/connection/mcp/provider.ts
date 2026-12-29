import * as vscode from "vscode";
import {
  type CancellationToken,
  type Disposable,
  type Event,
  EventEmitter,
  type ExtensionContext,
  Uri,
  workspace,
} from "vscode";

import { browserTab } from "../browser.ts";
import { type Address, studioHome } from "../home.ts";
import { homeName } from "../home-name.ts";
import type { Remote } from "../session.ts";
import { watchMcp } from "./availability.ts";
import { mcpAddress, mentionsEndpoint } from "./endpoint.ts";
import type { McpStatus } from "./status.ts";

// Declared under contributes.mcpServerDefinitionProviders in package.json.
export const mcpProviderId = "spook.homeAssistant";

// Application scope, so a workspace cannot turn it on against the user's wish.
const setting = "spook.mcp";

// The MCP API arrived in VS Code 1.101, the extension supports 1.100. Its
// types are not available, so describe the part we use ourselves.
type Definition = {
  readonly uri: Uri;
  readonly label: string;
  readonly version?: string;
};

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
  definition(
    label: string,
    uri: Uri,
    version?: string,
    headers?: Record<string, string>,
  ): Definition;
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
    register: (provider) => register.call(api.lm, mcpProviderId, provider),
    definition: (label, uri, version, headers) =>
      new Http(label, uri, headers, version),
  };
}

// Offer the MCP server of the connected home to the agents of VS Code, unless
// the user turned that off. Returns what to call when the connection changes.
export function registerMcp(
  context: ExtensionContext,
  current: () => Remote | undefined,
  proxy?: typeof import("../../desktop/mcp-proxy.ts").desktopMcp,
) {
  const api = mcpAPI();
  const changed = new EventEmitter<void>();
  let offered: Remote | undefined;
  let evaluation: Promise<Definition[]> | undefined;
  let watching: Remote | undefined;
  let stop: (() => void) | undefined;
  let loaded: boolean | undefined;
  let inactive = false;
  let registered = false;
  let disposed = false;
  let lifetime = new AbortController();
  let launch: ReturnType<NonNullable<typeof proxy>["start"]> | undefined;
  let resume: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  function reset() {
    lifetime.abort();
    lifetime = new AbortController();
    launch = undefined;
    clearTimeout(resume);
    resume = undefined;
    clearTimeout(retry);
  }
  // Give VS Code time to discard the old account on a same-address switch.
  function recycle() {
    reset();
    evaluation = Promise.resolve([]);
    resume = setTimeout(() => {
      resume = undefined;
      publish();
    }, 2000);
    changed.fire();
  }

  function enabled() {
    return workspace.getConfiguration(setting).get<boolean>("enabled", true);
  }

  // Look in the places Spook can read for a server the person added by hand.
  async function configured(endpoints: string[]) {
    const texts = [
      JSON.stringify({
        servers: workspace.getConfiguration("mcp").get("servers"),
      }),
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
    return texts.some((text) =>
      endpoints.some((endpoint) => mentionsEndpoint(text, endpoint)),
    );
  }

  // The app gets to its home by itself, but a person who adds the server by hand
  // takes an address they know. These are the ones they can have taken.
  async function byHand({ urls = [], client }: Remote) {
    const settings = workspace.getConfiguration("spook.studio");
    const known = [
      settings.get<string>("browserUrl"),
      await browserTab(),
      ...urls,
      "http://homeassistant.local:8123/",
      "https://homeassistant.local:8123/",
      "http://homeassistant:8123/",
      "https://homeassistant:8123/",
    ];
    return known.flatMap((home) => {
      const address =
        home && mcpAddress(home as Address, client.homeassistant, true);
      return address && "url" in address ? [address.url] : [];
    });
  }

  async function availability(): Promise<{ status: McpStatus; url?: string }> {
    const remote = offered;
    if (!registered) return { status: "unsupported" };
    if (!enabled()) return { status: "disabled" };
    if (!workspace.isTrusted) return { status: "untrusted" };
    if (!remote || disposed) return { status: "failed" };
    if (loaded === false) return { status: inactive ? "inactive" : "missing" };
    const bySpook = !!proxy?.takes(remote);
    if (bySpook && !proxy?.ready(remote)) return { status: "signin" };
    const address = mcpAddress(
      bySpook ? proxy!.first(remote) : remote.address,
      remote.client.homeassistant,
      bySpook,
    );
    if ("skipped" in address) return { status: address.skipped };
    const { url } = address;
    const endpoints =
      remote.home === studioHome ? [url, ...(await byHand(remote))] : [url];
    if (await configured(endpoints)) return { status: "duplicate" };
    if (offered !== remote || disposed || !enabled() || !workspace.isTrusted)
      return { status: "failed" };
    return { status: "offered", url };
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
    const label = `Home Assistant: ${homeName(remote)}`;
    const version = `${remote.client.homeassistant}+${remote.client.result.version}`;
    if (!proxy?.takes(remote))
      return [api.definition(label, Uri.parse(url), version)];

    // Agent Host can start directly from discovery without calling resolve.
    // Publish only the connection-scoped loopback endpoint and its local key.
    const signal = lifetime.signal;
    const active = () =>
      !signal.aborted &&
      !disposed &&
      remote === offered &&
      remote === current() &&
      enabled() &&
      workspace.isTrusted &&
      loaded !== false &&
      proxy.ready(remote);
    if (!active()) return [];
    const pending = (launch ??= proxy
      .start(remote, signal, active)
      .catch(() => undefined));
    const result = await pending;
    if (!result && launch === pending) launch = undefined;
    if (!active()) return [];

    // Without the proxy there is no server to offer. VS Code only asks again
    // when it hears of a change.
    if (!result) {
      clearTimeout(retry);
      retry = setTimeout(publish, 10_000);
      return [];
    }

    return [
      api.definition(label, Uri.parse(result.url), version, {
        Authorization: result.authorization,
      }),
    ];
  }

  function definitions() {
    return (evaluation ??= evaluate().catch(() => []));
  }

  function publish() {
    // All listeners must respect the same account-switch pause.
    if (disposed || resume !== undefined) return;
    clearTimeout(retry);
    const next =
      registered && enabled() && workspace.isTrusted ? offered : undefined;
    if (next !== watching) {
      stop?.();
      watching = next;
      stop = next?.client.subscribe
        ? watchMcp(next, (value, disabled) => {
            if (
              watching !== next ||
              (loaded === value && inactive === disabled)
            )
              return;
            inactive = disabled;
            // Keep the editor's capability snapshot in sync with this session.
            next.mcpServer = value;
            loaded = value;
            publish();
          })
        : undefined;
    }
    if (!next || loaded === false) reset();
    evaluation = undefined;
    changed.fire();

    const latest = definitions();
    void latest.then((found) => {
      if (disposed || latest !== evaluation) return;
      if (!found.length && launch) reset();
    });
  }

  const subscriptions: Disposable[] = [changed];

  if (api) {
    try {
      subscriptions.push(
        api.register({
          onDidChangeMcpServerDefinitions: changed.event,
          provideMcpServerDefinitions: () => definitions(),
          async resolveMcpServerDefinition(server, token) {
            const remote = offered;
            const snapshot = definitions();
            if (!(await snapshot).includes(server)) return;
            const { status } = await availability();
            if (
              status === "offered" &&
              snapshot === evaluation &&
              remote === current() &&
              !token?.isCancellationRequested
            )
              return server;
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
      const files = workspace.createFileSystemWatcher("**/.vscode/mcp.json");
      subscriptions.push(
        files,
        files.onDidCreate(publish),
        files.onDidChange(publish),
        files.onDidDelete(publish),
        workspace.onDidChangeWorkspaceFolders(publish),
      );
      if (proxy)
        subscriptions.push(
          proxy.onReady((remote) => {
            if (remote === offered) publish();
          }),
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
      reset();
      stop?.();
      offered = undefined;
    },
  });

  function update(remote?: Remote) {
    if (offered === remote) return;
    const replace = !!proxy && !!offered && !!remote;
    reset();
    offered = remote;
    inactive = false;
    loaded = remote?.mcpServer;
    if (replace) {
      stop?.();
      stop = undefined;
      watching = undefined;
      recycle();
    } else publish();
  }
  async function status(): Promise<McpStatus> {
    try {
      const { status } = await availability();
      if (status === "offered" && !(await definitions()).length)
        return "failed";
      return status;
    } catch {
      return "failed";
    }
  }
  return { update, status };
}
