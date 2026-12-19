import { refreshAccessToken, revokeToken } from "./oauth.ts";
import { SignInProblem } from "./problem.ts";

type Session = { clientId: string; refreshToken: string };

// Browser sessions belong to this extension host. Never write these addresses
// or tokens to workspace storage or use them to resume a different tab.
export class WebSessions {
  private readonly sessions = new Map<string, Session>();
  private disposed = false;

  homes() {
    return [...this.sessions.keys()];
  }

  remember(home: string, session: Session) {
    const previous = this.sessions.get(home);
    if (this.disposed) {
      void revokeToken(home, session.refreshToken).catch(() => undefined);
      return;
    }
    this.sessions.set(home, session);
    if (previous && previous.refreshToken !== session.refreshToken)
      void revokeToken(home, previous.refreshToken).catch(() => undefined);
  }

  async refresh(home: string, signal?: AbortSignal) {
    const session = this.sessions.get(home);
    if (!session || signal?.aborted) return;
    try {
      const token = await refreshAccessToken(home, session, { signal });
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
    await revokeToken(home, session.refreshToken);
  }

  dispose() {
    this.disposed = true;
    for (const home of this.sessions.keys())
      void this.signOut(home).catch(() => undefined);
  }
}
