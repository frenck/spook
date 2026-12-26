import type { ConnectingNotice } from "../connection/connecting.ts";
import type { Access, PendingLogin } from "../connection/controller.ts";
import type { ConnectionProbe } from "../connection/diagnosis.ts";
import { type Address, type Home, homeURL } from "../connection/home.ts";
import type { JoinedHomes } from "../connection/joined.ts";
import type { Remote, SessionWatch } from "../connection/session.ts";
import type { Homes, SavedHome } from "./homes.ts";
import type { Session } from "./oauth.ts";
import { mayResume } from "./route.ts";
import { SignInAttempts } from "./sign-in/attempt.ts";
import { signInWithBrowser } from "./sign-in/browser.ts";
import { placeOf } from "./sign-in/place.ts";
import { HomeRecognition, type Recognising } from "./sign-in/recognition.ts";
import { SignInRevocation } from "./sign-in/revoke.ts";
import { SavedSignIn } from "./sign-in/saved.ts";
import type { Answer } from "./who.ts";

type Deps = {
  homes: Homes;
  joined: () => JoinedHomes;
  probe: ConnectionProbe;
  watchSaved: (home: string, refreshToken: string) => SessionWatch;
  forgetVersions: (home: string) => Promise<void>;
  hideVersions: (home: string) => Promise<void>;
  // A connection of its own, next to the one of this window.
  open: (
    place: Pick<Remote, "home" | "address">,
    token: string,
    signal: AbortSignal,
  ) => Promise<Remote>;
};

// Signing in to a home that can have more than one address. A key says which
// home it is, and only the addresses the person confirmed for it say where.
export function savedSignIn(deps: Deps) {
  const { homes, joined, watchSaved, forgetVersions, hideVersions } = deps;
  const attempts = new SignInAttempts();
  const saved = new SavedSignIn({ ...deps, attempts });
  const recognition = new HomeRecognition({ ...deps, attempts });
  const revocation = new SignInRevocation(homes, deps.probe);

  async function signIn(
    requested: Home,
    signal: AbortSignal,
    stage: (session: PendingLogin) => void,
    notice?: ConnectingNotice,
  ): Promise<Access | undefined> {
    const { home, only, addresses } = requested;
    const attempt = attempts.of(signal);
    attempt.except = requested.except;
    let address = only ?? addresses?.[0] ?? homeURL(home);
    const known = await homes.get(home);
    signal.throwIfAborted();
    // Only for this one time: what comes after it can be saved already.
    const another = attempt.another === address;
    attempt.another = undefined;
    if (known && !another) {
      const result = await saved.use(requested, known, signal, notice);
      signal.throwIfAborted();
      if (!result || !("again" in result)) return result;
      address = result.again;
      attempt.refused = result.refused;
    } else if (!(await saved.mayUse(address, undefined, signal, notice)))
      return;
    signal.throwIfAborted();
    notice?.hide();

    const access = await signInWithBrowser({
      home: requested,
      address,
      attempt,
      signal,
      stage,
      homes,
      watchSaved,
    });
    // Maybe another home refused the last sign-in, and there is no new one that
    // can tell. So this home stays until there is, when it can be told apart.
    if (!access && known && attempt.refused) {
      if (known.told) await hideVersions(home);
      else if (await homes.forget(home, known.refreshToken))
        await forgetVersions(home);
    }
    return access;
  }

  return {
    place: (requested: Home) => placeOf(requested, homes, joined),
    signIn,
    renew: (home: string, signal: AbortSignal, at?: Address) =>
      saved.renew(home, signal, at),
    recognise: (remote: Remote, how: Recognising) =>
      recognition.recognise(remote, how),
    twin: (remote: Remote, answer: Answer, signal: AbortSignal) =>
      recognition.twin(remote, answer, signal),
    suggestions: (home: string) => recognition.suggestions(home),
    mayResume: (home: string) => mayResume(homes, home),
    confirmNetwork: (home: string) => revocation.confirmNetwork(home),
    revokeSaved: (home: SavedHome, plainHTTP?: Address) =>
      revocation.revoke(home, plainHTTP),
    revokeJoined: (home: SavedHome, session: Session, now?: Address) =>
      revocation.revokeJoined(home, session, now),
  };
}
