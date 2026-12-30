import type { ConnectingNotice } from "../../connection/connecting.ts";
import type { Access } from "../../connection/controller.ts";
import {
  type ConnectionProbe,
  explaining,
  isInTheWay,
} from "../../connection/diagnosis.ts";
import { type Address, type Home, plainLAN } from "../../connection/home.ts";
import { homeName } from "../../connection/home-name.ts";
import { HomeProblem, sessionChanged } from "../../connection/home-problem.ts";
import type { SessionWatch } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { AuthenticationError } from "../../protocol/handshake.ts";
import {
  addressesOf,
  allowsHTTP,
  type Homes,
  type SavedHome,
  stillSaved,
} from "../homes.ts";
import { refreshSaved } from "../oauth.ts";
import { confirmPlainHTTP } from "../plain-http.ts";
import { askNotAccepted, askUnproven } from "../questions.ts";
import { byItself, inTurn } from "../route.ts";
import type { SignInAttempts } from "./attempt.ts";
import { noAddress, notAccepted } from "./problems.ts";

type Deps = {
  homes: Homes;
  attempts: SignInAttempts;
  probe: ConnectionProbe;
  watchSaved: (home: string, refreshToken: string) => SessionWatch;
};

// Where to sign in again, because the saved sign-in does not work there.
type SignInAgain = { again: Address; refused?: boolean };

const isUnproven = (error: unknown): error is HomeProblem =>
  error instanceof HomeProblem && error.code === "unproven";

// Uses the sign-in that is kept on this device, at an address that takes it.
export class SavedSignIn {
  private readonly homes: Homes;
  private readonly attempts: SignInAttempts;
  private readonly probe: ConnectionProbe;
  private readonly watchSaved: Deps["watchSaved"];

  constructor({ homes, attempts, probe, watchSaved }: Deps) {
    this.homes = homes;
    this.attempts = attempts;
    this.probe = probe;
    this.watchSaved = watchSaved;
  }

  // Whether a sign-in may go to this address, which can be a question.
  async mayUse(
    address: Address,
    saved: SavedHome | undefined,
    signal: AbortSignal,
    notice?: ConnectingNotice,
  ) {
    if (!plainLAN(new URL(address)) || (saved && allowsHTTP(saved, address)))
      return true;
    const { http } = this.attempts.of(signal);
    const before = http.get(address);
    if (before) return before !== "no";

    notice?.hide();
    const choice = await confirmPlainHTTP(address, true);
    notice?.show();
    if (!signal.aborted) http.set(address, choice);
    return choice !== "no";
  }

  // The person asked for this home, so it may come with questions.
  async use(
    requested: Home,
    saved: SavedHome,
    signal: AbortSignal,
    notice?: ConnectingNotice,
  ): Promise<Exclude<Access, string> | SignInAgain | undefined> {
    const { home, only, except } = requested;
    const { homes } = this;
    const all = addressesOf(saved);
    if (only && !all.includes(only)) throw sessionChanged(home);
    const several = all.length > 1;
    // Those that need a question come last, so the person is not asked about
    // plain HTTP while HTTPS works.
    const left = all.filter((address) => !except?.includes(address));
    const order = [
      left.filter((address) => byItself(saved, address)),
      left.filter((address) => !byItself(saved, address)),
    ];
    const probe = explaining(this.probe);
    let unreachable: unknown;
    async function* answering() {
      // A caller that asks for one address looked there already.
      if (only) return yield* [only];
      if (!several) return yield* all;
      for (const addresses of order)
        try {
          yield* inTurn(addresses, probe, signal);
        } catch (error) {
          signal.throwIfAborted();
          if (isInTheWay(error)) unreachable = error;
          else unreachable ??= error;
        }
    }
    let failure: { error: unknown; address: Address } | undefined;
    let declined = false;
    let refusing: Address | undefined;
    for await (const address of answering()) {
      if (!(await this.mayUse(address, saved, signal, notice))) {
        declined = true;
        continue;
      }
      signal.throwIfAborted();

      let token: string | undefined;
      try {
        token = await refreshSaved(homes, saved, address, signal);
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof AuthenticationError) refusing ??= address;
        else failure ??= { error, address };
        continue;
      }
      signal.throwIfAborted();
      if (!token) {
        // Another window changed the home since the list of addresses was made.
        const now = await stillSaved(homes, saved);
        return now && this.use(requested, now, signal, notice);
      }

      await this.proven(saved, address);
      if (this.attempts.of(signal).http.get(address) === "always")
        await homes.allowHTTP(home, saved.refreshToken, address);
      return this.access(saved, address, token);
    }

    if (refusing && !several) return { again: refusing, refused: true };
    if (failure) {
      const { error, address } = failure;
      if (!isUnproven(error)) throw error;
      notice?.hide();
      return (await askUnproven(error.message))
        ? { again: address }
        : undefined;
    }
    if (!refusing) {
      if (unreachable && !declined) throw unreachable;
      return;
    }
    // With more addresses, a refusal can also come from another home. So what
    // is here stays until the person signed in and the home said who it is.
    notice?.hide();
    return (await askNotAccepted(notAccepted(home, refusing).message))
      ? { again: refusing }
      : undefined;
  }

  // Without a person asking. A sign-in only goes where that is fine.
  async renew(
    home: string,
    signal: AbortSignal,
    at?: Address,
    except: readonly Address[] = [],
  ): Promise<Access | undefined> {
    const saved = await this.homes.get(home);
    if (!saved) return;
    const all = addressesOf(saved);
    const several = all.length > 1;
    if (!all.length) throw noAddress(home);
    if (at && !all.includes(at)) return;
    const mine = at
      ? [at]
      : all.filter(
          (address) => byItself(saved, address) && !except.includes(address),
        );
    if (!mine.length)
      throw new HomeProblem(
        "by_hand",
        t(
          "Spook asks before it connects to {0} over unencrypted HTTP.",
          homeName(home),
        ),
      );

    const { homes, probe } = this;
    let failure: unknown;
    let unreachable: unknown;
    let stale = false;
    async function* answering() {
      if (mine.length === 1) return yield* mine;
      try {
        yield* inTurn(mine, probe, signal);
      } catch (error) {
        unreachable = error;
      }
    }
    for await (const address of answering()) {
      try {
        const token = await refreshSaved(homes, saved, address, signal);
        if (signal.aborted) return;
        if (!token) {
          stale = true;
          break;
        }

        await this.proven(saved, address);
        return this.access(saved, address, token);
      } catch (error) {
        if (signal.aborted) return;
        failure ??=
          several && error instanceof AuthenticationError
            ? notAccepted(home, address)
            : error;
      }
    }
    if (signal.aborted) return;
    // Another window changed the home since the list of addresses was made.
    if (stale) return this.renew(home, signal, at, except);
    throw failure ?? unreachable;
  }

  private access(
    { home, refreshToken }: SavedHome,
    address: Address,
    token: string,
  ) {
    return { token, address, watch: this.watchSaved(home, refreshToken) };
  }

  private async proven(saved: SavedHome, address: Address) {
    if (saved.unproven?.includes(address))
      await this.homes.proved(saved.home, saved.refreshToken, address);
  }
}
