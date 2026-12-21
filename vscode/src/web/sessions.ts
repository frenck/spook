import type { SessionWatch } from "../connection/session.ts";
import { repairRequests } from "../protocol/repair-flow.ts";
import { AuthenticationError } from "../protocol/handshake.ts";
import { refreshAccessToken, revokeToken } from "./oauth.ts";
import { SignInProblem } from "./problem.ts";

type Session = { clientId: string; refreshToken: string };

// Browser sessions belong to this extension host. Never write these addresses
// or tokens to workspace storage or use them to resume a different tab.
export class WebSessions {
  private readonly sessions = new Map<
    string,
    Session & { lifetime: AbortController }
  >();
  private disposed = false;

  homes() {
    return [...this.sessions.keys()];
  }

  signal(home: string) {
    return this.sessions.get(home)?.lifetime.signal;
  }

  discard(home: string, refreshToken: string) {
    if (this.sessions.get(home)?.refreshToken !== refreshToken)
      void revokeToken(home, refreshToken).catch(() => undefined);
  }

  remember(home: string, session: Session) {
    const previous = this.sessions.get(home);
    if (this.disposed) {
      this.discard(home, session.refreshToken);
      return;
    }
    this.sessions.set(home, { ...session, lifetime: new AbortController() });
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
      const closed = new AbortController();
      const request = repairRequests(home, async (signal) => {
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
      const token = await refreshAccessToken(home, session, {
        signal: signal
          ? AbortSignal.any([signal, session.lifetime.signal])
          : session.lifetime.signal,
      });
      if (this.sessions.get(home) !== session || signal?.aborted) return;
      if (token) return token;
    } catch (error) {
      if (signal?.aborted || this.sessions.get(home) !== session) return;
      if (
        error instanceof SignInProblem &&
        (error.code === "unreachable" || error.code === "unavailable")
      )
        throw Object.assign(new Error("Home Assistant unavailable"), {
          code: "disconnected",
        });
      throw error;
    }
    // Interactive sign-in continues directly to authorization on invalid_grant.
    this.sessions.delete(home);
    if (background) {
      session.lifetime.abort();
      throw new AuthenticationError();
    }
  }

  async signOut(home: string) {
    const session = this.sessions.get(home);
    if (!session) return;
    this.sessions.delete(home);
    session.lifetime.abort();
    await revokeToken(home, session.refreshToken);
  }

  dispose() {
    this.disposed = true;
    for (const home of this.sessions.keys())
      void this.signOut(home).catch(() => undefined);
  }
}
