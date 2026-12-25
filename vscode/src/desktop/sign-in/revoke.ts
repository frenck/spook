import type { ConnectionProbe } from "../../connection/diagnosis.ts";
import type { Address } from "../../connection/home.ts";
import { whereIs } from "../../connection/home-name.ts";
import { addressesOf, type Homes, type SavedHome } from "../homes.ts";
import { revoke, type Session } from "../oauth.ts";
import { confirmPlainHTTP } from "../plain-http.ts";
import { byItself, inTurn } from "../route.ts";

// Letting go of a sign-in takes it to the home once more.
export class SignInRevocation {
  private readonly homes: Homes;
  private readonly probe: ConnectionProbe;
  // Where the person said yes to plain HTTP for this.
  private agreed: Address | undefined;

  constructor(homes: Homes, probe: ConnectionProbe) {
    this.homes = homes;
    this.probe = probe;
  }

  // The question about plain HTTP is only for a home that has nothing else.
  async confirmNetwork(home: string) {
    const saved = await this.homes.get(home);
    if (saved && !addressesOf(saved).length) return true;
    if (await mayResume(this.homes, home)) return true;
    this.agreed = whereIs(home);
    return (await confirmPlainHTTP(this.agreed, false)) !== "no";
  }

  async revoke(saved: SavedHome, sure = this.agreed) {
    const all = addressesOf(saved);
    const now = whereIs(saved.home);
    const mine = [now, ...all.filter((address) => address !== now)].filter(
      (address) =>
        all.includes(address) && (address === sure || byItself(saved, address)),
    );
    let failure: unknown;
    const answering = inTurn(mine, this.probe, AbortSignal.timeout(10_000));
    for await (const address of answering)
      try {
        return await revoke(address, saved);
      } catch (error) {
        failure ??= error;
      }
    throw failure ?? new Error("No address to revoke at");
  }

  // Of a home that became part of this one. An address of this one only gets
  // it after showing that it knows it.
  revokeJoined(home: SavedHome, session: Session, now?: Address) {
    const unproven = [...addressesOf(home)];
    return this.revoke({ ...home, ...session, unproven }, now);
  }
}

// Any address that takes a sign-in without a question will do.
export async function mayResume(homes: Homes, home: string) {
  const saved = await homes.get(home);
  return (
    !!saved && addressesOf(saved).some((address) => byItself(saved, address))
  );
}
