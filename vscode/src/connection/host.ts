import type { VersionStore } from "../editor/drafts/history/versions.ts";
import type { FlowRequest } from "../protocol/onboarding/config-flow.ts";
import type { SendToHome } from "../protocol/repair-flow.ts";
import type { ConnectingNotice } from "./connecting.ts";
import type { ConnectionProbe } from "./diagnosis.ts";
import type { RegisterHandoff } from "./handoff.ts";
import type { Address, Home } from "./home.ts";
import type { Way } from "./home-problem.ts";
import type { RenameHost } from "./rename-prompt.ts";
import type { Remote, SessionWatch, StudioConnection } from "./session.ts";

export type PendingLogin = {
  accept(): Promise<void | SessionWatch>;
  discard(): void;
  // An access token lasts half an hour. Repairing Spook can take longer.
  renew?(signal: AbortSignal): Promise<string | undefined>;
};

// Without an address, a home is at the only one it has here.
export type Access =
  string | { token: string; address?: Address; watch?: SessionWatch };

export type Offer = <T>(answer: Promise<T>) => Promise<T>;

export type SavedSignOut = (active: () => boolean) => Promise<void>;

export type GetPast = (way: Way, address: Address) => Promise<boolean>;

// What VS Code on a computer, Studio Code Server and a browser each do in their
// own way. What a host leaves out, it cannot do.
export type ConnectionHost = {
  desktop: boolean;
  savedSignOut?(remote: Remote): SavedSignOut | undefined;
  mcpProxy?: typeof import("../desktop/mcp-proxy.ts").desktopMcp;
  registerTerminal?: typeof import("../desktop/terminal/profile.ts").registerTerminal;
  socket?: (url: string) => WebSocket;
  // Every other request to a home. Without it, that is `fetch`.
  send?: SendToHome;
  // Asks for what gets Spook past something in front of a home, and says
  // whether there is something new to try. A browser does this itself.
  getPast?: GetPast;
  registerHandoff?: RegisterHandoff;
  // Which home is meant, and where it can be. Without it, an address is all
  // there is to know about a home.
  place?(requested: Home): Promise<Home>;
  signIn(
    home: Home,
    signal: AbortSignal,
    // Nothing of a new sign-in is saved before its connection works.
    stage: (session: PendingLogin) => void,
    notice?: ConnectingNotice,
    // For a question that can go unseen. Until it is answered, asking for the
    // home again starts over.
    offer?: Offer,
  ): PromiseLike<Access | undefined>;
  // Whether this home can connect without asking anything. Over plain HTTP,
  // that needs an address that was allowed for good.
  mayResume?(home: string): Promise<boolean>;
  // Stops when this is not the home it should be. That can take a question,
  // which only comes when a person asked for the connection.
  recognise?(
    remote: Remote,
    attempt: { login: boolean; asked: boolean; signal: AbortSignal },
  ): Promise<void>;
  // A person just connected, and has a moment for something that can wait.
  connected?(remote: Remote, current: () => boolean): void;
  // Asks for an address, starting with the one that did not work.
  askAddress?(home?: string): PromiseLike<Address | undefined>;
  // Studio Code Server has its own home, and cannot do all that VS Code on a
  // computer can.
  inStudio?: boolean;
  pick(): Promise<Home | undefined>;
  savedHomes?(): Promise<Home[]>;
  discoverHomes?(found: (home: Home) => void, finished: () => void): () => void;
  refresh(
    home: string,
    signal: AbortSignal,
    at?: Address,
    except?: readonly Address[],
  ): Promise<Access | undefined>;
  studio?: StudioConnection;
  // Sets up an integration in the home of Studio Code Server, which has its
  // own route.
  studioFlow?: FlowRequest;
  // Where earlier versions are kept. Without it, only in memory.
  versions?: VersionStore;
  probe?: ConnectionProbe;
} & Partial<RenameHost>;
