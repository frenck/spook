import type { ConnectionProbe } from "../../connection/diagnosis.ts";
import { type Address, madeUpKey } from "../../connection/home.ts";
import { cleanName, homeName } from "../../connection/home-name.ts";
import {
  GoOnWith,
  HomeProblem,
  sessionChanged,
} from "../../connection/home-problem.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { timely } from "../../pause.ts";
import {
  addressesOf,
  type HomeIdentity,
  type Homes,
  type SavedHome,
} from "../homes.ts";
import { refreshSaved, revokeNew } from "../oauth.ts";
import { prove } from "../proof.ts";
import {
  askAnother,
  askJoin,
  askOther,
  askUnsure,
  tellMadeRoom,
  tellTwoRunning,
} from "../questions.ts";
import { byItself, inTurn } from "../route.ts";
import { type Answer, remembers, whoIs } from "../who.ts";
import type { SignInAttempt, SignInAttempts } from "./attempt.ts";
import { cancelled, otherHome } from "./problems.ts";

type Deps = {
  homes: Homes;
  attempts: SignInAttempts;
  probe: ConnectionProbe;
  forgetVersions: (home: string) => Promise<void>;
  // A connection of its own, next to the one of this window.
  open: (
    place: Pick<Remote, "home" | "address">,
    token: string,
    signal: AbortSignal,
  ) => Promise<Remote>;
};

export type Recognising = {
  // Whether the person signed in just now.
  login: boolean;
  // Whether they are there to answer a question.
  asked: boolean;
  signal: AbortSignal;
};

// Finds out which home answered: the one it has to be, a copy of it, another
// one, or one that is saved here already under another address.
export class HomeRecognition {
  private readonly homes: Homes;
  private readonly attempts: SignInAttempts;
  private readonly probe: ConnectionProbe;
  private readonly forgetVersions: Deps["forgetVersions"];
  private readonly open: Deps["open"];
  // What homes say about themselves stays in memory, until the person adds it.
  private readonly suggested: Map<string, Address[]>;

  constructor({ homes, attempts, probe, forgetVersions, open }: Deps) {
    this.homes = homes;
    this.attempts = attempts;
    this.probe = probe;
    this.forgetVersions = forgetVersions;
    this.open = open;
    this.suggested = new Map();
  }

  // Where else a home says that it can be reached.
  suggestions(home: string) {
    return this.suggested.get(home) ?? [];
  }

  // Which start another saved home is at now. Only when it answers by itself.
  private async visit(saved: SavedHome, signal: AbortSignal) {
    const until = timely(signal, 10_000);
    const mine = addressesOf(saved).filter((address) =>
      byItself(saved, address),
    );
    if (!mine.length) return;
    let remote: Remote | undefined;
    try {
      for await (const address of inTurn(mine, this.probe, until)) {
        const token = await refreshSaved(
          this.homes,
          saved,
          address,
          until,
        ).catch(() => undefined);
        if (!token) continue;
        remote = await this.open({ home: saved.home, address }, token, until);
        return (await whoIs(remote))?.told;
      }
    } catch {
      // It is not there, and that is an answer as well.
    } finally {
      remote?.client.close();
    }
    return undefined;
  }

  // Another home here that is the same one as this. It only says so itself, and
  // using one home gives it the sign-in of the other. So first it proves that
  // it knows that sign-in, also over HTTPS, and before it hears anything else
  // about that home. A copy knows it too, so this also looks whether both are
  // one running home.
  async twin(
    remote: Remote,
    { told }: Answer,
    signal: AbortSignal,
  ): Promise<{ other: SavedHome; certain: boolean } | undefined> {
    const { home, address } = remote;
    const saved = await this.homes.saved();
    // Keep Apart is written down with only one of the two.
    const apart = saved.find((item) => item.home === home)?.apart;
    for (const other of saved) {
      if (
        other.home === home ||
        other.told?.id !== told.id ||
        other.told.who !== told.who ||
        other.apart?.includes(home) ||
        apart?.includes(other.home)
      )
        continue;
      const soon = timely(signal, 10_000);
      const knows = await prove(address, other.refreshToken, soon).then(
        () => true,
        () => false,
      );
      signal.throwIfAborted();
      if (!knows) continue;

      const now = await this.visit(other, signal);
      signal.throwIfAborted();
      if (now?.start === told.start) return { other, certain: true };
      if (now?.id === told.id) {
        await this.homes.keepApart(other.home, other.refreshToken, [home]);
        tellTwoRunning(other.home, address);
      }
      if (now) continue;
      // The other one does not answer. What this one remembers of it is the next
      // best thing.
      const again = await whoIs(remote, other.told.start);
      if (again && remembers(again, other.told))
        return { other, certain: false };
    }
    return undefined;
  }

  // An address of a home can be of another one by now, or of a copy. Then it
  // only goes on when the person says so. At the address of the last connection,
  // a home with the same ID is taken for the one that was there.
  private async checkAddress(
    { home, address }: Remote,
    saved: SavedHome,
    before: HomeIdentity,
    {
      answer,
      another,
      asked,
      attempt,
    }: {
      answer?: Answer;
      another: boolean;
      asked: boolean;
      attempt: SignInAttempt;
    },
  ) {
    const remove = async (): Promise<never> => {
      await this.homes.removeAddress(home, saved.refreshToken, address);
      const { except } = attempt;
      throw new GoOnWith({ home, ...(except && { except }) });
    };

    if (another) {
      const problem = otherHome(home, address);
      if (!asked) throw problem;
      if (await askOther(problem.message, home)) return remove();
      throw cancelled();
    }

    if (before.address === address || (answer && remembers(answer, before)))
      return;
    if (!asked)
      throw new HomeProblem(
        "unsure_home",
        t(
          "The home at {0} does not remember your last connection to {1}.",
          address,
          homeName(home),
        ),
      );
    const several = addressesOf(saved).length > 1;
    const choice = await askUnsure(home, address, several);
    if (choice === "remove") return remove();
    if (choice !== "connect") throw cancelled();
  }

  // Another home lives at the only address of this one, and takes its sign-in
  // too. What is here is not for that one, so the person first signs in to it.
  private async askSignIn(
    { home, address }: Remote,
    { asked, attempt }: { asked: boolean; attempt: SignInAttempt },
  ): Promise<never> {
    const problem = otherHome(home, address);
    if (!asked) throw problem;
    if (!(await askAnother(problem.message, home))) throw cancelled();
    attempt.another = address;
    throw new GoOnWith({ home, only: address });
  }

  // The person signed in to a home that is here already, under another key. One
  // home or two, that is up to them.
  private async offerTwin(
    remote: Remote,
    answer: Answer,
    // The home that had this address, when it moves to the other one.
    from: string | undefined,
    signal: AbortSignal,
  ) {
    const { home, address } = remote;
    const found = await this.twin(remote, answer, signal);
    if (!found) return;
    const { other, certain } = found;
    const choice = await askJoin({ home: other.home, address, certain });
    signal.throwIfAborted();
    if (choice === "join") {
      // The new sign-in is not needed: the one of the home works here too.
      const added = await this.homes.addAddress(
        other.home,
        other.refreshToken,
        address,
        { from },
      );
      if (!added) throw sessionChanged(other.home);
      if (from) tellMadeRoom(from, address);
      throw new GoOnWith({ home: other.home, only: address });
    }
    if (choice !== "apart") throw cancelled();
    await this.homes.keepApart(other.home, other.refreshToken, [home]);
  }

  // Another home lives at the address of a saved one. The drafts, history and
  // pins of that one are not for this one. So the new home gets a place of its
  // own, and the old one stays without this address.
  private async makePlace(
    remote: Remote,
    saved: SavedHome,
    { told }: Answer,
    attempt: SignInAttempt,
  ): Promise<never> {
    const { home: key, address } = remote;
    const { http, login } = attempt;
    // Only a new sign-in gets here. Without one there is nothing to save.
    if (!login) throw sessionChanged(saved.home);
    const fresh: SavedHome = {
      ...login,
      home: key,
      name: cleanName(remote.name) || undefined,
      addresses: [address],
      told,
      ...(http.get(address) === "always" && { allowsHTTP: [address] }),
    };
    // Whoever writes a sign-in owns it. Stopping halfway would otherwise revoke
    // what is saved a moment later.
    attempt.login = undefined;
    let made = false;
    try {
      made = await this.homes.makeRoom(saved, fresh);
    } finally {
      if (!made) void revokeNew(address, login).catch(() => undefined);
    }
    if (!made) throw sessionChanged(saved.home);
    // The person signed in over plain HTTP just now, so that is not asked again
    // before the next time. What was allowed for good was for the old home.
    if (!http.has(address)) http.set(address, "once");
    tellMadeRoom(saved.home, address);
    throw new GoOnWith({ home: key, only: address });
  }

  // Before anything of this home is shown or sent: is this the home it has to
  // be? It throws when it is not, or when there is no person to ask.
  async recognise(remote: Remote, { login, asked, signal }: Recognising) {
    const { home } = remote;
    const attempt = this.attempts.of(signal);
    const saved = await this.homes.get(home);
    const before = saved?.told;
    const several = !!saved && addressesOf(saved).length > 1;
    const answer = await whoIs(
      remote,
      several || !login ? before?.start : undefined,
    ).catch((error) => {
      // A home that cannot say it now is no reason to stop, unless it matters:
      // a new sign-in gets everything of the home that it is for.
      if (login && before) throw error;
      return undefined;
    });
    signal.throwIfAborted();
    if (answer) attempt.told = answer.told;

    // Another home lives where this one was. A repair in Home Assistant can give
    // a home a new ID, so one that took the saved sign-in and remembers the last
    // connection is still the same. After a new sign-in, saying that it does is
    // not enough.
    const another =
      !!before &&
      !!answer &&
      answer.told.id !== before.id &&
      (login || !remembers(answer, before));
    // With only one address left, that can still be another one than last time.
    if (before && (several || (!login && !another)))
      await this.checkAddress(remote, saved, before, {
        answer,
        another,
        asked,
        attempt,
      });
    signal.throwIfAborted();
    if (another && !login) return this.askSignIn(remote, { asked, attempt });
    if (login && attempt.refused && !another) await this.forgetVersions(home);
    if (!answer) return;
    if (!another) this.suggested.set(home, answer.addresses);
    if (saved && !login)
      await this.homes.recognise(home, saved.refreshToken, answer.told);
    if (!login || (before && !another)) return;

    if (!another) return this.offerTwin(remote, answer, undefined, signal);
    const fresh = { ...remote, home: madeUpKey() };
    await this.offerTwin(fresh, answer, home, signal);
    signal.throwIfAborted();
    return this.makePlace(fresh, saved, answer, attempt);
  }
}
