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

  async refresh(home: string, signal?: AbortSignal) {
    const session = this.sessions.get(home);
    if (!session || signal?.aborted) return;
    try {
      const token = await refreshAccessToken(home, session, {
        signal: signal
          ? AbortSignal.any([signal, session.lifetime.signal])
          : session.lifetime.signal,
      });
      if (this.sessions.get(home) !== session || signal?.aborted) return;
      if (!token) this.sessions.delete(home);
      return token;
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
