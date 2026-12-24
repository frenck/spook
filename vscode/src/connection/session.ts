import type { RepairRequest } from "../protocol/repair-flow.ts";
import type { SetupHandler } from "../protocol/setup.ts";
import {
  connectEditor,
  editorError,
  type EditorClient,
} from "../protocol/client.ts";
import type { Contract } from "../protocol/compatibility.ts";
import { endpoint, type Address } from "./home.ts";
import { cleanName } from "./home-name.ts";
export type Remote = {
  // What this home is known by on this device. Never where to send something.
  home: string;
  // Where this connection goes. The same home can have more addresses.
  address: Address;
  // What the home calls itself, when it says so. Texts use `homeName`.
  name?: string;
  client: EditorClient;
  // Who signed in, as a fingerprint.
  account?: string;
  repairRequest?: RepairRequest;
  mcpServer?: boolean;
  supervisor?: boolean;
  // Where the home keeps its time. Not there when it did not say.
  timeZone?: string;
  // Home Assistant accepts connections before all its integrations run.
  starting?: boolean;
  detachDebuggers?: Set<() => Promise<void>>;
};

export type Place = Pick<Remote, "home" | "address">;

export type StudioConnection = (
  version: string,
  contract: Contract,
  closed: (reason?: string) => void,
  signal?: AbortSignal,
  setup?: SetupHandler,
) => Promise<Remote>;

export async function connectHome(
  place: Place,
  token: string,
  version: string,
  contract: Contract,
  closed: (reason?: string) => void,
  setup?: SetupHandler,
  socket: (url: string) => WebSocket = (url) => new WebSocket(url),
  signal?: AbortSignal,
): Promise<Remote> {
  return connectSocket(
    place,
    socket(endpoint(place.address)),
    token,
    version,
    contract,
    closed,
    setup,
    signal,
  );
}

export async function connectSocket(
  { home, address }: Place,
  socket: WebSocket,
  token: string,
  version: string,
  contract: Contract,
  closed: (reason?: string) => void,
  setup?: SetupHandler,
  signal?: AbortSignal,
): Promise<Remote> {
  const client = await connectEditor(
    socket,
    token,
    version,
    contract,
    closed,
    setup,
    signal,
  );
  signal?.addEventListener("abort", client.close, { once: true });
  try {
    signal?.throwIfAborted();
    const config = await client.request<{
      components?: unknown;
      state?: unknown;
      time_zone?: unknown;
    }>("get_config");
    const mcpServer =
      Array.isArray(config?.components) &&
      config.components.includes("mcp_server");
    const supervisor =
      Array.isArray(config?.components) && config.components.includes("hassio");
    return {
      home,
      address,
      client,
      name: remoteName(config),
      mcpServer,
      supervisor,
      timeZone: knownZone(config?.time_zone),
      starting: isStarting(config),
    };
  } catch (error) {
    client.close();
    throw error;
  } finally {
    signal?.removeEventListener("abort", client.close);
  }
}

// A shared debugger subscription can keep runs paused after socket close.
// Give every attached debugger a chance to release its own pauses first.
async function closeRemote(remote: Remote) {
  const detach = remote.detachDebuggers;
  if (detach?.size) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled([...detach].map(async (close) => close())),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 3000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  remote.client.close();
}

type Subscription = { dispose(): void };
export type SessionWatch = (remote: Remote) => Promise<Subscription>;

// A connection that ended by itself, and why.
export type Lost = { remote: Remote; reason: string };
type Changed = (remote?: Remote, lost?: Lost) => void;
type Open = (closed: (reason?: string) => void) => Promise<Remote>;
type Guard = (candidate: Remote, current: () => boolean) => Promise<void>;

// Replace the current connection only once its successor is ready. A late
// close event from an earlier home must never disconnect the new one.
export class Session {
  current?: Remote;
  private generation = 0;
  private subscription?: Subscription;
  private readonly changed: Changed;
  private readonly guard?: Guard;

  constructor(changed: Changed, guard?: Guard) {
    this.guard = guard;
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
    if (signal?.aborted) throw editorError("disconnected");
    const generation = ++this.generation;
    let failure: Error | undefined;
    let interrupt: ((error: Error) => void) | undefined;
    const current = () =>
      !signal?.aborted && !failure && generation === this.generation;
    let remote: Remote | undefined;
    remote = await open((reason = "disconnected") => {
      failure = editorError(reason);
      interrupt?.(failure);
      if (!remote || this.current !== remote) return;
      this.subscription?.dispose();
      this.subscription = undefined;
      this.current = undefined;
      this.changed(undefined, { remote, reason });
    });
    let subscription: Subscription | undefined;
    const abort = () => interrupt?.(editorError("disconnected"));
    try {
      if (!current()) throw failure ?? editorError("disconnected");
      // A socket can close while the keychain or account prompt is pending.
      // Keep the original reason so permission failures never trigger a retry.
      const interrupted = new Promise<never>((_, reject) => {
        interrupt = reject;
      });
      signal?.addEventListener("abort", abort, { once: true });
      if (watch) {
        const watching = watch(remote).then((listener) => {
          if (current()) subscription = listener;
          else listener.dispose();
        });
        await Promise.race([watching, interrupted]);
        if (!current()) throw failure ?? editorError("disconnected");
      }
      if (this.guard) {
        await Promise.race([this.guard(remote, current), interrupted]);
        if (!current()) throw failure ?? editorError("disconnected");
      }
    } catch (error) {
      subscription?.dispose();
      remote.client.close();
      throw error;
    } finally {
      interrupt = undefined;
      signal?.removeEventListener("abort", abort);
    }
    const previous = this.current;
    this.subscription?.dispose();
    this.subscription = subscription;
    this.current = remote;
    this.changed(remote);
    if (previous) await closeRemote(previous);
    return remote;
  }

  // Keep an attempt to connect to another home going when asked to.
  async disconnect(home?: string, keepAttempt = false) {
    if (home && this.current?.home !== home) return;
    if (!keepAttempt) this.generation++;
    const previous = this.current;
    this.subscription?.dispose();
    this.subscription = undefined;
    this.current = undefined;
    this.changed();
    if (previous) await closeRemote(previous);
  }
}

export function isStarting(config: { state?: unknown } | undefined) {
  return config?.state === "NOT_RUNNING" || config?.state === "STARTING";
}

// This computer has a list of its own, and a name that is not on it would stop
// every text with a time in it.
function knownZone(timeZone: unknown) {
  if (typeof timeZone !== "string" || !timeZone) return;
  try {
    new Intl.DateTimeFormat("en", { timeZone });
    return timeZone;
  } catch {
    return;
  }
}

function remoteName(config: unknown) {
  return config && typeof config === "object" && "location_name" in config
    ? cleanName(config.location_name) || undefined
    : undefined;
}
