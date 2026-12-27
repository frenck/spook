import { type Address, type Home, homeURL } from "../connection/home.ts";
import { cleanName, knowSavedHomes } from "../connection/home-name.ts";
import type { SessionWatch } from "../connection/session.ts";
import { AuthenticationError } from "../protocol/handshake.ts";
import { repairRequests } from "../protocol/repair-flow.ts";
import { CodedError } from "../protocol/values.ts";
import { refreshAccessToken, revokeToken } from "./oauth.ts";
import { SignInProblem } from "./problem.ts";

type Names = Pick<Home, "name" | "chosenName"> & {
  // The person heard that this home shares its name with another one.
  toldSharedName?: boolean;
};
type Session = { clientId: string; refreshToken: string };

// A home that does not answer can be back in a minute, so that ends nothing.
export async function freshToken(
  home: Address,
  session: Session,
  signal: AbortSignal,
) {
  try {
    return await refreshAccessToken(home, session, { signal });
  } catch (error) {
    if (
      error instanceof SignInProblem &&
      (error.code === "unreachable" || error.code === "unavailable")
    )
      throw new CodedError("disconnected", "Home Assistant unavailable");
    throw error;
  }
}

// Browser sessions belong to this extension host. Never write these addresses
// or tokens to workspace storage or use them to resume a different tab.
export class WebSessions {
  private readonly sessions = new Map<
    string,
    Session & { lifetime: AbortController }
  >();
  // Until the person signs out, also while a sign-in is renewed.
  private readonly names = new Map<string, Names>();
  private disposed = false;

  homes(): Home[] {
    return Array.from(this.sessions.keys(), (home) => ({
      home,
      name: this.names.get(home)?.name,
      chosenName: this.names.get(home)?.chosenName,
    }));
  }

  private call(home: string, names: Names) {
    if (!this.sessions.has(home)) return false;
    this.names.set(home, { ...this.names.get(home), ...names });
    knowSavedHomes(this.homes());
    return true;
  }

  // Without a name, the home goes by its own again.
  rename(home: string, chosenName?: string) {
    return this.call(home, { chosenName });
  }

  // Whether the person still has to hear that this saved home shares its name.
  tellSharedName(home: string, others: string[]) {
    if (!this.sessions.has(home) || this.names.get(home)?.toldSharedName)
      return false;
    for (const each of [home, ...others])
      this.call(each, { toldSharedName: true });
    return true;
  }

  private drop(home: string) {
    this.sessions.delete(home);
    knowSavedHomes(this.homes());
  }

  signal(home: string) {
    return this.sessions.get(home)?.lifetime.signal;
  }

  discard(home: string, refreshToken: string) {
    // A session that cannot be ended now expires in Home Assistant.
    if (this.sessions.get(home)?.refreshToken !== refreshToken)
      void revokeToken(homeURL(home), refreshToken).catch(() => undefined);
  }

  remember(home: string, session: Session) {
    const previous = this.sessions.get(home);
    if (this.disposed) {
      this.discard(home, session.refreshToken);
      return;
    }
    this.sessions.set(home, { ...session, lifetime: new AbortController() });
    knowSavedHomes(this.homes());
    if (previous) {
      previous.lifetime.abort();
      this.discard(home, previous.refreshToken);
    }
  }

  // A later login at the same address must never inherit an open repair.
  repairWatch(home: string): SessionWatch | undefined {
    const lifetime = this.signal(home);
    if (!lifetime) return;
    return async (remote) => {
      if (remote.home !== home || this.signal(home) !== lifetime)
        throw new AuthenticationError();
      const name = cleanName(remote.name);
      if (name) this.call(home, { name });
      const closed = new AbortController();
      const request = repairRequests(homeURL(home), async (signal) => {
        if (this.signal(home) !== lifetime) return;
        const accessToken = await this.resume(home, signal);
        if (accessToken && this.signal(home) === lifetime)
          return { accessToken, invalidate() {} };
      });
      remote.repairRequest = (id, data, signal) =>
        request(id, data, AbortSignal.any([signal, lifetime, closed.signal]));
      return {
        dispose() {
          closed.abort();
          delete remote.repairRequest;
        },
      };
    };
  }

  refresh(home: string, signal?: AbortSignal) {
    return this.renew(home, signal, false);
  }

  resume(home: string, signal: AbortSignal) {
    return this.renew(home, signal, true);
  }

  private async renew(
    home: string,
    signal: AbortSignal | undefined,
    background: boolean,
  ) {
    const session = this.sessions.get(home);
    if (!session || signal?.aborted) return;
    try {
      const token = await freshToken(
        homeURL(home),
        session,
        signal
          ? AbortSignal.any([signal, session.lifetime.signal])
          : session.lifetime.signal,
      );
      if (this.sessions.get(home) !== session || signal?.aborted) return;
      if (token) return token;
    } catch (error) {
      if (signal?.aborted || this.sessions.get(home) !== session) return;
      throw error;
    }
    // Interactive sign-in continues directly to authorization on invalid_grant.
    this.drop(home);
    if (background) {
      this.names.delete(home);
      session.lifetime.abort();
      throw new AuthenticationError();
    }
  }

  async signOut(home: string) {
    const session = this.sessions.get(home);
    if (!session) return;
    this.names.delete(home);
    this.drop(home);
    session.lifetime.abort();
    await revokeToken(homeURL(home), session.refreshToken);
  }

  dispose() {
    this.disposed = true;
    // A session that cannot be ended now expires in Home Assistant.
    for (const home of this.sessions.keys())
      void this.signOut(home).catch(() => undefined);
  }
}
