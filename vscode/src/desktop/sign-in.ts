import { env, ProgressLocation, Uri, window } from "vscode";

import type { ConnectingNotice } from "../connection/connecting.ts";
import type { Access, PendingLogin } from "../connection/controller.ts";
import {
  connectionFailure,
  type ConnectionProbe,
} from "../connection/diagnosis.ts";
import {
  type Address,
  type Home,
  homeURL,
  madeUpKey,
  plainLAN,
  studioHome,
} from "../connection/home.ts";
import { cleanName, homeName, whereIs } from "../connection/home-name.ts";
import { GoOnWith, HomeProblem } from "../connection/home-problem.ts";
import type { Joined } from "../connection/joined.ts";
import type { Remote, SessionWatch } from "../connection/session.ts";
import { t } from "../i18n.ts";
import { AuthenticationError } from "../protocol/handshake.ts";
import { CodedError } from "../protocol/values.ts";
import {
  addressesOf,
  allowsHTTP,
  type Homes,
  type Saved,
  type Told,
} from "./homes.ts";
import {
  authorize,
  refresh,
  refreshSaved,
  revoke,
  type Session,
} from "./oauth.ts";
import { confirmPlainHTTP, type NetworkChoice } from "./plain-http.ts";
import { prove } from "./proof.ts";
import {
  askJoin,
  askNotAccepted,
  askOther,
  askUnproven,
  askUnsure,
  tellMadeRoom,
  tellTwoRunning,
} from "./questions.ts";
import { byItself, inTurn } from "./route.ts";
import { type Answer, remembers, whoIs } from "./who.ts";

type Deps = {
  homes: Homes;
  joined: () => Joined;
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

const isUnproven = (error: unknown) =>
  error instanceof HomeProblem && error.code === "unproven";

function notAccepted(home: string, address: Address) {
  return new HomeProblem(
    "not_accepted",
    t(
      "{0} did not accept the sign-in of {1}. The sign-in ended, or this is the address of another home now.",
      address,
      homeName(home),
    ),
  );
}

// Somebody was asked, and chose not to go on. There is nothing to tell.
const cancelled = () => new CodedError("account_cancelled", "Cancelled");

// Another window signed in or out in the meantime, so what was chosen does not
// count any more.
const changed = (home: string) =>
  new HomeProblem(
    "by_hand",
    t(
      "The saved session for {0} changed. Choose the home again.",
      homeName(home),
    ),
  );

const nowhere = (home: string) =>
  new HomeProblem(
    "by_hand",
    t(
      "{0} has no address any more. Add one in Manage Saved Homes.",
      homeName(home),
    ),
  );

const keyOnly = () =>
  new HomeProblem(
    "by_hand",
    t(
      "This home is not saved on this device any more. Connect to it by its address.",
    ),
  );

function madeUp(home: string) {
  return new URL(home).hostname.endsWith(".invalid");
}

// Signing in to a home that can have more than one address. A key says which
// home it is, and only the addresses somebody confirmed for it say where.
export function savedSignIn({
  homes,
  joined,
  probe,
  watchSaved,
  forgetVersions,
  hideVersions,
  open,
}: Deps) {
  // What somebody answered, and what the home said, for one attempt. Going on
  // with the same home at the same address does not ask the same again.
  type Attempt = {
    http: Map<Address, NetworkChoice>;
    told?: Told;
    // A new sign-in, until it is saved. Without an owner it gets revoked.
    login?: Session;
    // The only address of the home did not take its sign-in any more.
    refused?: boolean;
    // The address that is on its way out, also when this goes on elsewhere.
    except?: Address;
  };
  const attempts = new WeakMap<AbortSignal, Attempt>();
  function attemptOf(signal: AbortSignal) {
    const attempt: Attempt = attempts.get(signal) ?? { http: new Map() };
    attempts.set(signal, attempt);
    return attempt;
  }
  // What homes say about themselves stays in memory, until somebody adds it.
  const suggested = new Map<string, Address[]>();

  // Which home somebody means. An address belongs to the home that has it, and
  // is a new home otherwise, whatever it was before.
  async function place(requested: Home): Promise<Home> {
    if (requested.home === studioHome) return requested;
    const { only, except } = requested;
    const saved = await homes.list();
    // Right after homes were joined, only the sign-in says so.
    const joining = (await homes.saved()).find((item) =>
      item.joining?.some(({ home }) => home === (only ?? requested.home)),
    )?.home;
    const key = joined()[requested.home] ?? joining ?? requested.home;
    const known = saved.find(({ home, addresses }) =>
      only ? addresses?.includes(only) : home === key,
    );
    if (known && !known.addresses?.length) throw nowhere(known.home);
    if (known)
      return {
        ...known,
        name: known.name ?? requested.name,
        ...(only && { only }),
        ...(except && {
          except,
          addresses: known.addresses?.filter((address) => address !== except),
        }),
      };
    if (!only) {
      if (madeUp(key)) throw keyOnly();
      return { ...requested, home: key, addresses: [homeURL(key)] };
    }
    const taken =
      saved.some(({ home }) => home === only) || !!(joined()[only] ?? joining);
    return {
      ...requested,
      home: taken ? madeUpKey() : only,
      addresses: [only],
    };
  }

  async function mayUse(
    address: Address,
    saved: Saved | undefined,
    signal: AbortSignal,
    notice?: ConnectingNotice,
  ) {
    if (!plainLAN(new URL(address)) || (saved && allowsHTTP(saved, address)))
      return true;
    const { http } = attemptOf(signal);
    const before = http.get(address);
    if (before) return before !== "no";
    notice?.hide();
    const choice = await confirmPlainHTTP(address, true);
    notice?.show();
    if (!signal.aborted) http.set(address, choice);
    return choice !== "no";
  }

  async function nowProven(saved: Saved, address: Address) {
    if (saved.unproven?.includes(address))
      await homes.proved(saved.home, saved.refreshToken, address);
  }

  // Tries the addresses that answer. Those that need a question come last, so
  // nobody is asked about plain HTTP while HTTPS works.
  async function useSaved(
    { home, only, except }: Home,
    saved: Saved,
    signal: AbortSignal,
    notice?: ConnectingNotice,
  ): Promise<
    Exclude<Access, string> | { again: Address; refused?: boolean } | undefined
  > {
    const all = addressesOf(saved);
    const several = all.length > 1;
    const left = all.filter((address) => address !== except);
    const order = [
      left.filter((address) => byItself(saved, address)),
      left.filter((address) => !byItself(saved, address)),
    ];
    let nobody: unknown;
    async function* inOrder() {
      // Whoever asks for one address looked there already.
      if (only || !several) return yield* only ? [only] : all;
      for (const addresses of order)
        try {
          yield* inTurn(addresses, probe, signal);
        } catch (error) {
          signal.throwIfAborted();
          nobody ??= error;
        }
    }

    let failure: unknown;
    let declined = false;
    let refusing: Address | undefined;
    for await (const address of inOrder()) {
      if (!(await mayUse(address, saved, signal, notice))) {
        declined = true;
        continue;
      }
      signal.throwIfAborted();
      let token: string | undefined;
      try {
        token = await refresh(address, saved, signal);
      } catch (error) {
        signal.throwIfAborted();
        failure ??= Object.assign(error as Error, { address });
        continue;
      }
      signal.throwIfAborted();
      if (!token) {
        refusing ??= address;
        continue;
      }
      if ((await homes.get(home))?.refreshToken !== saved.refreshToken) return;
      await nowProven(saved, address);
      if (attemptOf(signal).http.get(address) === "always")
        await homes.allowHTTP(home, saved.refreshToken, address);
      return { token, address, watch: watchSaved(home, saved.refreshToken) };
    }

    if (refusing && !several) {
      if ((await homes.get(home))?.refreshToken !== saved.refreshToken) return;
      return { again: refusing, refused: true };
    }
    if (failure) {
      if (!isUnproven(failure)) throw failure;
      const { address, message } = failure as HomeProblem & {
        address: Address;
      };
      notice?.hide();
      return (await askUnproven(message)) ? { again: address } : undefined;
    }
    if (!refusing) {
      if (nobody && !declined) throw nobody;
      return;
    }
    // With more addresses, a refusal can also come from another home. So what
    // is here stays until somebody signed in and the home said who it is.
    notice?.hide();
    return (await askNotAccepted(notAccepted(home, refusing).message))
      ? { again: refusing }
      : undefined;
  }

  async function logIn(
    { home, name }: Home,
    address: Address,
    signal: AbortSignal,
    stage: (session: PendingLogin) => void,
  ): Promise<Access | undefined> {
    return window.withProgress(
      {
        location: ProgressLocation.Notification,
        title: t("Sign in to Home Assistant in your browser"),
        cancellable: true,
      },
      async (_, cancel) => {
        const controller = new AbortController();
        const subscription = cancel.onCancellationRequested(() =>
          controller.abort(),
        );
        const timeout = setTimeout(() => controller.abort(), 180000);
        try {
          const login = await authorize(
            address,
            (url) => env.openExternal(Uri.parse(url)),
            AbortSignal.any([controller.signal, signal]),
          );
          const attempt = attemptOf(signal);
          attempt.login = login.session;
          const discard = () => {
            if (attempt.login === login.session)
              void revoke(address, login.session).catch(() => undefined);
          };
          if (controller.signal.aborted || signal.aborted) {
            discard();
            return;
          }
          const accept = async () => {
            const { http, told } = attempt;
            const { refreshToken } = login.session;
            await homes.update(
              home,
              {
                ...(name && { name }),
                told,
                proves: told && true,
                ...login.session,
              },
              address,
            );
            if (http.get(address) === "always")
              await homes.allowHTTP(home, refreshToken, address);
            return watchSaved(home, refreshToken);
          };
          const renew = (signal: AbortSignal) =>
            refresh(address, login.session, signal);
          stage({ accept, discard, renew });
          return { token: login.accessToken, address };
        } catch (error) {
          const message = await connectionFailure(
            error,
            address,
            undefined,
            signal,
            t("Home Assistant sign-in failed or timed out. Try again."),
          );
          if (!cancel.isCancellationRequested && !signal.aborted)
            void window.showErrorMessage(message);
          return;
        } finally {
          clearTimeout(timeout);
          subscription.dispose();
        }
      },
    );
  }

  async function signIn(
    requested: Home,
    signal: AbortSignal,
    stage: (session: PendingLogin) => void,
    notice?: ConnectingNotice,
  ): Promise<Access | undefined> {
    const { home, only, addresses } = requested;
    attemptOf(signal).except = requested.except;
    let address = only ?? addresses?.[0] ?? homeURL(home);
    const saved = await homes.get(home);
    signal.throwIfAborted();
    if (saved) {
      const result = await useSaved(requested, saved, signal, notice);
      signal.throwIfAborted();
      if (!result || !("again" in result)) return result;
      address = result.again;
      attemptOf(signal).refused = result.refused;
    } else if (!(await mayUse(address, undefined, signal, notice))) return;
    signal.throwIfAborted();
    notice?.hide();
    const access = await logIn(requested, address, signal, stage);
    // Maybe another home refused the last sign-in, and there is no new one that
    // can tell. So this home stays until there is, when it can be told apart.
    if (!access && saved && attemptOf(signal).refused) {
      if (saved.told) await hideVersions(home);
      else if (await homes.forget(home, saved.refreshToken))
        await forgetVersions(home);
    }
    return access;
  }

  // Without anybody asking. A sign-in only goes where that is fine.
  async function renew(
    home: string,
    signal: AbortSignal,
    at?: Address,
  ): Promise<Access | undefined> {
    const saved = await homes.get(home);
    if (!saved) return;
    const all = addressesOf(saved);
    const several = all.length > 1;
    if (!all.length) throw nowhere(home);
    if (at && !all.includes(at)) return;
    const mine = at ? [at] : all.filter((address) => byItself(saved, address));
    if (!mine.length) {
      if (!several) return;
      throw new HomeProblem("by_hand", t("Connect to this home yourself."));
    }

    let failure: unknown;
    let nobody: unknown;
    let stale = false;
    async function* inOrder() {
      if (mine.length === 1) return yield* mine;
      try {
        yield* inTurn(mine, probe, signal);
      } catch (error) {
        nobody = error;
      }
    }
    for await (const address of inOrder()) {
      try {
        const token = await refreshSaved(homes, saved, address, signal);
        if (signal.aborted) return;
        if (!token) {
          stale = true;
          break;
        }

        await nowProven(saved, address);
        return { token, address, watch: watchSaved(home, saved.refreshToken) };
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
    if (stale) return renew(home, signal, at);
    throw failure ?? nobody;
  }

  // Which start another saved home is at now. Only when it answers by itself.
  async function visit(saved: Saved, signal: AbortSignal) {
    const until = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
    const mine = addressesOf(saved).filter((address) =>
      byItself(saved, address),
    );
    if (!mine.length) return;
    let remote: Remote | undefined;
    try {
      for await (const address of inTurn(mine, probe, until)) {
        const token = await refresh(address, saved, until).catch(
          () => undefined,
        );
        if (!token) continue;
        remote = await open({ home: saved.home, address }, token, until);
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
  async function twin(
    remote: Remote,
    { told }: Answer,
    signal: AbortSignal,
  ): Promise<{ other: Saved; certain: boolean } | undefined> {
    const { home, address } = remote;
    const saved = await homes.saved();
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
      const soon = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
      const knows = await prove(address, other.refreshToken, soon).then(
        () => true,
        () => false,
      );
      signal.throwIfAborted();
      if (!knows) continue;

      const now = await visit(other, signal);
      signal.throwIfAborted();
      if (now?.start === told.start) return { other, certain: true };
      if (now?.id === told.id) {
        await homes.keepApart(other.home, other.refreshToken, [home]);
        tellTwoRunning(other.home, address);
      }
      if (now) continue;
      // Nobody to compare with. What it remembers is the next best thing.
      const again = await whoIs(remote, other.told.start);
      if (again && remembers(again, other.told))
        return { other, certain: false };
    }
    return undefined;
  }

  // One of the addresses of a home can be of another one by now, or of a copy.
  // Then it only goes on when somebody says so.
  async function checkAddress(
    { home, address }: Remote,
    saved: Saved,
    before: Told,
    answer: Answer | undefined,
    { asked, attempt }: { asked: boolean; attempt: Attempt },
  ) {
    async function remove(): Promise<never> {
      await homes.removeAddress(home, saved.refreshToken, address);
      const { except } = attempt;
      throw new GoOnWith({ home, ...(except && { except }) });
    }

    if (answer && answer.told.id !== before.id) {
      if (!asked)
        throw new HomeProblem(
          "other_home",
          t(
            "{0} is the address of another home now, not of {1}.",
            address,
            homeName(home),
          ),
        );
      if (await askOther(home, address)) return remove();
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
    const choice = await askUnsure(home, address);
    if (choice === "remove") return remove();
    if (choice !== "connect") throw cancelled();
  }

  // Somebody signed in to a home that is here already, under another key. One
  // home or two, that is up to them.
  async function offerTwin(
    remote: Remote,
    answer: Answer,
    // The home that had this address, when it moves to the other one.
    from: string | undefined,
    signal: AbortSignal,
  ) {
    const { home, address } = remote;
    const found = await twin(remote, answer, signal);
    if (!found) return;
    const { other, certain } = found;
    const choice = await askJoin({ home: other.home, address, certain });
    signal.throwIfAborted();
    if (choice === "join") {
      // The new sign-in is not needed: the one of the home works here too.
      const added = await homes.addAddress(
        other.home,
        other.refreshToken,
        address,
        { from },
      );
      if (!added) throw changed(other.home);
      if (from) tellMadeRoom(from, address);
      throw new GoOnWith({ home: other.home, only: address });
    }
    if (choice !== "apart") throw cancelled();
    await homes.keepApart(other.home, other.refreshToken, [home]);
  }

  // Another home lives at the address of a saved one. The drafts, history and
  // pins of that one are not for this one. So the new home gets a place of its
  // own, and the old one stays without this address.
  async function makePlace(
    remote: Remote,
    saved: Saved,
    { told }: Answer,
    attempt: Attempt,
  ): Promise<never> {
    const { home: key, address } = remote;
    const { http } = attempt;
    const fresh: Saved = {
      ...attempt.login!,
      home: key,
      name: cleanName(remote.name) || undefined,
      addresses: [address],
      told,
      proves: true,
      ...(http.get(address) === "always" && { allowsHTTP: [address] }),
    };
    if (!(await homes.makeRoom(saved, fresh))) throw changed(saved.home);
    attempt.login = undefined;
    // Somebody signed in over plain HTTP just now, so that is not asked again
    // before the next time. What was allowed for good was for the old home.
    if (!http.has(address)) http.set(address, "once");
    tellMadeRoom(saved.home, address);
    throw new GoOnWith({ home: key, only: address });
  }

  // Before anything of this home is shown or sent: is this the home it has to
  // be? It throws when it is not, or when nobody is there to ask.
  async function recognise(
    remote: Remote,
    {
      login,
      asked,
      signal,
    }: { login: boolean; asked: boolean; signal: AbortSignal },
  ) {
    const { home } = remote;
    const attempt = attemptOf(signal);
    const saved = await homes.get(home);
    const before = saved?.told;
    const several = !!saved && addressesOf(saved).length > 1;
    const answer = await whoIs(
      remote,
      several ? before?.start : undefined,
    ).catch((error) => {
      // A home that cannot say it now is no reason to stop, unless it matters:
      // a new sign-in gets everything of the home that it is for.
      if (login && before) throw error;
      return undefined;
    });
    signal.throwIfAborted();
    if (answer) attempt.told = answer.told;

    if (several && before)
      await checkAddress(remote, saved, before, answer, { asked, attempt });
    signal.throwIfAborted();
    // Somebody signed in where the home was, and another one lives there now.
    const another =
      login && !several && !!before && !!answer && answer.told.id !== before.id;
    if (login && attempt.refused && !another) await forgetVersions(home);
    if (!answer) return;
    if (!another) suggested.set(home, answer.addresses);
    if (saved && !login)
      await homes.recognise(home, saved.refreshToken, answer.told);
    if (!login || (before && !another)) return;

    if (!another) return offerTwin(remote, answer, undefined, signal);
    const fresh = { ...remote, home: madeUpKey() };
    await offerTwin(fresh, answer, home, signal);
    return makePlace(fresh, saved, answer, attempt);
  }

  // Any address that takes a sign-in without a question will do.
  async function mayResume(home: string) {
    const saved = await homes.get(home);
    return (
      !!saved && addressesOf(saved).some((address) => byItself(saved, address))
    );
  }

  // Letting go of a sign-in takes it to the home once more. The question about
  // plain HTTP is only for a home that has nothing else.
  let agreed: Address | undefined;
  async function confirmNetwork(home: string) {
    const saved = await homes.get(home);
    if (saved && !addressesOf(saved).length) return true;
    if (await mayResume(home)) return true;
    agreed = whereIs(home);
    return (await confirmPlainHTTP(agreed, false)) !== "no";
  }

  async function revokeSaved(saved: Saved, sure: Address | undefined = agreed) {
    const all = addressesOf(saved);
    const now = whereIs(saved.home);
    const mine = [now, ...all.filter((address) => address !== now)].filter(
      (address) =>
        all.includes(address) && (address === sure || byItself(saved, address)),
    );
    let failure: unknown;
    for await (const address of inTurn(
      mine,
      probe,
      AbortSignal.timeout(10_000),
    ))
      try {
        return await revoke(address, saved);
      } catch (error) {
        failure ??= error;
      }
    throw failure ?? new Error("No address to revoke at");
  }

  // Of a home that became part of this one. An address of this one only gets
  // it after showing that it knows it.
  const revokeJoined = (home: Saved, session: Session, now?: Address) =>
    revokeSaved({ ...home, ...session, unproven: [...addressesOf(home)] }, now);

  return {
    confirmNetwork,
    revokeSaved,
    revokeJoined,
    place,
    signIn,
    renew,
    recognise,
    twin,
    mayResume,
    suggestions: (home: string) => suggested.get(home) ?? [],
  };
}
