import type { SetupHandler } from "../protocol/setup.ts";
import {
  connectEditor,
  editorError,
  type EditorClient,
} from "../protocol/client.ts";
import type { Contract } from "../protocol/compatibility.ts";
import { endpoint, displayName } from "./home.ts";
export type Remote = {
  home: string;
  name: string;
  client: EditorClient;
  mcpServer?: boolean;
};

export type StudioConnection = (
  version: string,
  contract: Contract,
  closed: (reason?: string) => void,
) => Promise<Remote>;

export async function connectHome(
  home: string,
  token: string,
  version: string,
  contract: Contract,
  closed: (reason?: string) => void,
  setup?: SetupHandler,
  socket: (url: string) => WebSocket = (url) => new WebSocket(url),
): Promise<Remote> {
  return connectSocket(
    home,
    socket(endpoint(home)),
    token,
    version,
    contract,
    closed,
    setup,
  );
}

export async function connectSocket(
  home: string,
  socket: WebSocket,
  token: string,
  version: string,
  contract: Contract,
  closed: (reason?: string) => void,
  setup?: SetupHandler,
): Promise<Remote> {
  const client = await connectEditor(
    socket,
    token,
    version,
    contract,
    closed,
    setup,
  );
  try {
    const config = await client.request<{ components?: unknown }>("get_config");
    const mcpServer =
      Array.isArray(config?.components) &&
      config.components.includes("mcp_server");
    return { home, client, name: remoteName(config, home), mcpServer };
  } catch (error) {
    client.close();
    throw error;
  }
}

type Subscription = { dispose(): void };
export type SessionWatch = (remote: Remote) => Promise<Subscription>;

type Open = (closed: (reason?: string) => void) => Promise<Remote>;
type Guard = (candidate: Remote, current: () => boolean) => Promise<void>;

// Replace the current connection only once its successor is ready. A late
// close event from an earlier home must never disconnect the new one.
export class Session {
  current?: Remote;
  private generation = 0;
  private subscription?: Subscription;
  private readonly changed: (remote?: Remote) => void;

  private readonly dropped?: (home: string) => void;
  private readonly guard?: Guard;

  constructor(
    changed: (remote?: Remote) => void,
    dropped?: (home: string) => void,
    guard?: Guard,
  ) {
    this.guard = guard;
    this.dropped = dropped;
    this.changed = changed;
  }

  // A new login is stored only after the account guard accepts it.
  async watchSaved(remote: Remote, watch: SessionWatch) {
    if (this.current !== remote) return;
    const subscription = await watch(remote);
    if (this.current !== remote) return subscription.dispose();
    this.subscription?.dispose();
    this.subscription = subscription;
  }

  async switchTo(open: Open, signal?: AbortSignal, watch?: SessionWatch) {
    const generation = ++this.generation;
    let closed = false;
    const current = () =>
      !signal?.aborted && !closed && generation === this.generation;
    let remote: Remote | undefined;
    remote = await open((reason) => {
      closed = true;
      if (!remote || this.current !== remote) return;
      this.subscription?.dispose();
      this.subscription = undefined;
      this.current = undefined;
      this.changed();
      if (reason === "disconnected" || reason === "timeout")
        this.dropped?.(remote.home);
    });
    let subscription: Subscription | undefined;
    try {
      if (!current()) throw editorError("disconnected");
      if (watch) {
        subscription = await watch(remote);
        if (!current()) throw editorError("disconnected");
      }
      if (this.guard) {
        await this.guard(remote, current);
        if (!current()) throw editorError("disconnected");
      }
    } catch (error) {
      subscription?.dispose();
      remote.client.close();
      throw error;
    }
    const previous = this.current;
    this.subscription?.dispose();
    this.subscription = subscription;
    this.current = remote;
    this.changed(remote);
    previous?.client.close();
    return remote;
  }

  disconnect(home?: string) {
    if (home && this.current?.home !== home) return;
    this.generation++;
    const previous = this.current;
    this.subscription?.dispose();
    this.subscription = undefined;
    this.current = undefined;
    this.changed();
    previous?.client.close();
  }
}

function remoteName(config: unknown, home: string) {
  return displayName(
    config && typeof config === "object" && "location_name" in config
      ? config.location_name
      : undefined,
    new URL(home).host,
  );
}
