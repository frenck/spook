import type { ConnectionProbe } from "../../connection/diagnosis.ts";
import type { Address } from "../../connection/home.ts";
import { whereIs } from "../../connection/home-name.ts";
import { addressesOf, type Homes, type SavedHome } from "../homes.ts";
import { revokeSaved, type Session } from "../oauth.ts";
import { confirmPlainHTTP } from "../plain-http.ts";
import { byItself, inTurn, mayResume } from "../route.ts";

// The address where the person said yes to plain HTTP, for this one time. It is
// empty when there was nothing to ask.
export type NetworkConsent = { plainHTTP?: Address };

// Letting go of a sign-in takes it to the home once more.
export class SignInRevocation {
  private readonly homes: Homes;
  private readonly probe: ConnectionProbe;

  constructor(homes: Homes, probe: ConnectionProbe) {
    this.homes = homes;
    this.probe = probe;
  }

  // The question about plain HTTP is only for a home that has nothing else.
  // There is no answer when the person said no.
  async confirmNetwork(home: string): Promise<NetworkConsent | undefined> {
    const saved = await this.homes.get(home);
    if (saved && !addressesOf(saved).length) return {};
    if (await mayResume(this.homes, home)) return {};
    const plainHTTP = whereIs(home);
    const choice = await confirmPlainHTTP(plainHTTP, false);
    return choice === "no" ? undefined : { plainHTTP };
  }

  // Another sign-in than the one of the home comes in `session`.
  async revoke(saved: SavedHome, plainHTTP?: Address, session?: Session) {
    const all = addressesOf(saved);
    const now = whereIs(saved.home);
    const mine = [now, ...all.filter((address) => address !== now)].filter(
      (address) =>
        all.includes(address) &&
        (address === plainHTTP || byItself(saved, address)),
    );
    let failure: unknown;
    const answering = inTurn(mine, this.probe, AbortSignal.timeout(10_000));
    for await (const address of answering)
      try {
        return await revokeSaved(this.homes, saved, address, session);
      } catch (error) {
        failure ??= error;
      }
    throw failure ?? new Error("No address to revoke at");
  }

  // Of a home that became part of this one. An address of this one only gets
  // it after showing that it knows it.
  revokeJoined(home: SavedHome, session: Session, now?: Address) {
    const unproven = [...addressesOf(home)];
    return this.revoke(home, now, { ...session, unproven });
  }
}
