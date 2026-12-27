import type { SecretStorage } from "vscode";

import type { Address, Home } from "../connection/home.ts";
import { cleanName } from "../connection/home-name.ts";
import { withHomeLock } from "./home-lock.ts";
import type { Session } from "./oauth.ts";
import { isEmpty, keepPass, knowPasses, type Pass, passAt } from "./pass.ts";

// What Spook in a home told about it over a connection of an administrator.
export type HomeIdentity = {
  id: string;
  // Who signed in, as a fingerprint that is the same at every address.
  who: string;
  // Which start of the home this was, and through which address.
  start: string;
  address: Address;
};

export type SavedHome = Omit<Home, "only" | "except"> &
  Session & {
    // The person allowed plain HTTP at these addresses for good. It lives with
    // the sign-in, so signing out or forgetting the home forgets it too.
    allowsHTTP?: Address[];
    // What gets Spook past something in front of an address, by that address.
    passes?: Record<string, Pass>;
    // The person heard that this home shares its name with another one.
    toldSharedName?: boolean;
    // The person was offered an address of this home for when they are away.
    offeredAddress?: boolean;
    told?: HomeIdentity;
    // Homes with the same ID that the person wants to keep apart.
    apart?: string[];
    // Homes that are part of this one from now on, until everything they had
    // on this device has moved here. Their sign-in still has to be revoked.
    joining?: Joining[];
  };

type Joining = { home: string } & Session;

// A saved home with the sign-in it had a moment ago. Another window can have
// signed in or out since, and then nothing here is about that home any more.
export type SignIn = Pick<SavedHome, "home" | "refreshToken">;

function find(entries: SavedHome[], { home, refreshToken }: SignIn) {
  return entries.find(
    (entry) => entry.home === home && entry.refreshToken === refreshToken,
  );
}

// A home that never got another address has its key for one. A home has none
// when another home took over the only one it had.
export function addressesOf({
  home,
  addresses,
}: Pick<SavedHome, "home" | "addresses">) {
  return addresses ?? [home as Address];
}

// An early build had one answer for the whole home, which is not enough.
export function allowsHTTP({ allowsHTTP }: SavedHome, address: Address) {
  return Array.isArray(allowsHTTP) && allowsHTTP.includes(address);
}

export const has = (saved: SavedHome, address: Address) =>
  addressesOf(saved).includes(address);

// The home as it is saved now, for as long as it has this sign-in, and this
// address when it is about one. Another window can change both at any moment, so
// look again after everything that takes time.
export async function stillSaved(
  homes: Pick<Homes, "get">,
  { home, refreshToken }: SignIn,
  address?: Address,
) {
  const saved = await homes.get(home);
  if (saved?.refreshToken === refreshToken && (!address || has(saved, address)))
    return saved;
}

function leaveOut(
  entry: SavedHome,
  list: "allowsHTTP" | "unproven",
  address: Address,
) {
  const left = entry[list]?.filter((item) => item !== address);
  if (left?.length) entry[list] = left;
  else delete entry[list];
}

// A pass belongs to an address, so it goes wherever the address goes.
function addPasses(entry: SavedHome) {
  const passes = addressesOf(entry)
    .map((address) => [address, passAt(address)] as const)
    .filter(([, pass]) => !isEmpty(pass));
  if (passes.length) entry.passes = Object.fromEntries(passes);
  else delete entry.passes;
}

// What the person allowed at an address goes with it.
function takeOut(entry: SavedHome, address: Address) {
  entry.addresses = addressesOf(entry).filter((item) => item !== address);
  leaveOut(entry, "allowsHTTP", address);
  leaveOut(entry, "unproven", address);
}

function shown(saved: SavedHome): Home {
  const { home, name, chosenName } = saved;
  return { home, name, chosenName, addresses: addressesOf(saved) };
}

// Also of the addresses without one, as those get nothing of another address.
const know = (entries: SavedHome[]) =>
  knowPasses(
    entries.flatMap((entry) =>
      addressesOf(entry).map(
        (address) => [address, entry.passes?.[address] ?? {}] as const,
      ),
    ),
  );

export const sessionKey = "spook.session";
type Storage = Pick<SecretStorage, "get" | "store" | "delete">;
let writes = Promise.resolve();

export class Homes {
  private readonly secrets: Storage;
  constructor(secrets: Storage) {
    this.secrets = secrets;
  }
  private async all(): Promise<SavedHome[]> {
    const raw = (await this.secrets.get(sessionKey)) || "[]";
    // Every change writes the whole list again. A home that is left out here
    // because it looks wrong is gone, with a sign-in that is still to be revoked.
    const data = JSON.parse(raw) as SavedHome | SavedHome[];
    // The first OAuth build stored a single session.
    const entries = Array.isArray(data) ? data : [data];
    know(entries);
    return entries;
  }
  private async save(entries: SavedHome[]) {
    entries.forEach(addPasses);
    if (entries.length)
      await this.secrets.store(sessionKey, JSON.stringify(entries));
    else await this.secrets.delete(sessionKey);
    know(entries);
  }
  // Every home shares one secret. Serialize the entire read-modify-write
  // operation, including the session check made after a departure prompt.
  private change<T>(apply: (entries: SavedHome[]) => Promise<T>) {
    const result = writes.then(() =>
      withHomeLock(async () => apply(await this.all())),
    );
    writes = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  async list(): Promise<Home[]> {
    await writes;
    return (await this.all()).map(shown);
  }
  // Keep the session identity private while the user chooses a home and an
  // action. Another window may sign in at the same address during either step.
  async choices() {
    await writes;
    return (await this.all()).map((saved) => {
      const { home, refreshToken } = saved;
      return {
        entry: shown(saved),
        // Only a home that said which one it is can have more addresses.
        addressable: !!saved.told,
        rename: (value?: string) => this.rename(home, value, refreshToken),
        current: () => stillSaved(this, saved),
      };
    });
  }
  // With everything that is known, for telling two of them apart.
  async saved() {
    await writes;
    return this.all();
  }
  async get(home: string) {
    await writes;
    return (await this.all()).find((entry) => entry.home === home);
  }
  // The person signed in to this home, through this address. What else is known
  // about the home by now stays, also when that changed during the sign-in.
  update(
    home: string,
    session: Omit<SavedHome, "home">,
    address = home as Address,
  ) {
    return this.change(async (entries) => {
      const before = entries.find((entry) => entry.home === home);
      const others = entries.filter((entry) => entry !== before);
      const entry: SavedHome = {
        ...(before ?? (address !== home && { addresses: [address] })),
        ...session,
        home,
      };
      const taken = others.some((item) => has(item, address));
      // It was free when the person went to the browser. An address is of one
      // home, so this new one cannot be saved any more.
      if (!before && taken)
        throw new Error("Another home has this address by now");
      if (!has(entry, address) && !taken)
        entry.addresses = [...addressesOf(entry), address];
      leaveOut(entry, "unproven", address);
      await this.save([entry, ...others]);
    });
  }

  // Changes a home that still has the sign-in it was chosen with, and says
  // whether it had. Its place in the list stays the same.
  private edit(
    home: string,
    refreshToken: string,
    apply: (entry: SavedHome) => void | false,
  ) {
    return this.change(async (entries) => {
      const entry = find(entries, { home, refreshToken });
      if (!entry) return false;
      const before = JSON.stringify(entry);
      if (apply(entry) === false) return false;
      if (JSON.stringify(entry) !== before) await this.save(entries);
      return true;
    });
  }

  allowHTTP(home: string, refreshToken: string, address: Address) {
    return this.edit(home, refreshToken, (entry) => {
      if (!allowsHTTP(entry, address))
        entry.allowsHTTP = [...(entry.allowsHTTP ?? []), address];
    });
  }

  // What this home is, as heard over the connection that uses this sign-in.
  recognise(home: string, refreshToken: string, told: HomeIdentity) {
    return this.edit(home, refreshToken, (entry) => {
      // What answers at an address that was removed can be another home.
      if (!has(entry, told.address)) return false;
      entry.told = told;
      return;
    });
  }

  keepApart(home: string, refreshToken: string, others: string[]) {
    return this.edit(home, refreshToken, (entry) => {
      entry.apart = [...new Set([...(entry.apart ?? []), ...others])];
    });
  }

  // These change one address in the list as it is by now. Another window can
  // have changed the rest of it since the person looked. They say whether the
  // home still had this sign-in, and this could be done.

  // The first connection to an address can need one, before there is a home.
  changePass(address: Address, apply: (pass: Pass) => Pass) {
    return this.change(async (entries) => {
      keepPass(address, apply(passAt(address)));
      if (entries.some((item) => has(item, address))) await this.save(entries);
    });
  }

  // Until it proved once that it knows the sign-in, an address is not trusted
  // with it. An address is of one home, so `from` is the one that loses it.
  addAddress(
    home: string,
    refreshToken: string,
    address: Address,
    { proven = false, from }: { proven?: boolean; from?: string } = {},
  ) {
    return this.change(async (entries) => {
      const entry = find(entries, { home, refreshToken });
      const owner = entries.find(
        (item) => item !== entry && has(item, address),
      );
      if (!entry || (owner && owner.home !== from)) return false;

      if (owner) takeOut(owner, address);
      if (!has(entry, address)) {
        entry.addresses = [...addressesOf(entry), address];
        if (!proven) entry.unproven = [...(entry.unproven ?? []), address];
      }
      await this.save(entries);
      return true;
    });
  }

  removeAddress(home: string, refreshToken: string, address: Address) {
    return this.edit(home, refreshToken, (entry) => {
      if (addressesOf(entry).join() === address) return false;
      takeOut(entry, address);
      return;
    });
  }

  // The order is the order in which they are tried.
  moveAddress(
    home: string,
    refreshToken: string,
    address: Address,
    by: -1 | 1,
  ) {
    return this.edit(home, refreshToken, (entry) => {
      const addresses = [...addressesOf(entry)];
      const place = addresses.indexOf(address);
      if (place < 0) return;
      addresses.splice(place, 1);
      addresses.splice(Math.max(place + by, 0), 0, address);
      entry.addresses = addresses;
    });
  }

  proved(home: string, refreshToken: string, address: Address) {
    return this.edit(home, refreshToken, (entry) =>
      leaveOut(entry, "unproven", address),
    );
  }

  // Another home answers at an address of this one, and the person signed in to
  // it. It is saved next to this one, which keeps everything but the address.
  makeRoom(old: SignIn, fresh: SavedHome) {
    return this.change(async (entries) => {
      const entry = find(entries, old);
      if (!entry) return false;
      for (const address of addressesOf(fresh)) takeOut(entry, address);
      await this.save([fresh, ...entries]);
      return true;
    });
  }

  // One home from here on, with the sign-in of the first. This one write
  // decides it, for both sign-ins the person was asked about. What the other
  // one had moves after that, and `joining` is there until all of it did.
  join(into: SignIn, from: SignIn) {
    return this.change(async (entries) => {
      const entry = find(entries, into);
      const other = find(entries, from);
      if (!entry || !other || entry === other) return false;

      const more = addressesOf(other).filter((address) => !has(entry, address));
      entry.addresses = [...addressesOf(entry), ...more];
      // They showed that they know the other sign-in, and get this one now.
      if (more.length) entry.unproven = [...(entry.unproven ?? []), ...more];
      const allowed = [
        ...new Set([...(entry.allowsHTTP ?? []), ...(other.allowsHTTP ?? [])]),
      ];
      if (allowed.length) entry.allowsHTTP = allowed;
      if (!entry.chosenName && other.chosenName)
        entry.chosenName = other.chosenName;

      const { home, clientId, refreshToken } = other;
      entry.joining = [
        ...(entry.joining ?? []),
        ...(other.joining ?? []),
        { home, clientId, refreshToken },
      ];
      await this.save(entries.filter((item) => item !== other));
      return true;
    });
  }

  // Everything of that home is with this one now.
  joined(home: string, from: string) {
    return this.change(async (entries) => {
      const entry = entries.find((item) => item.home === home);
      if (!entry?.joining) return;
      const left = entry.joining.filter((item) => item.home !== from);
      if (left.length === entry.joining.length) return;
      if (left.length) entry.joining = left;
      else delete entry.joining;
      await this.save(entries);
    });
  }

  // Without a name, the home goes by its own again.
  rename(home: string, name: string | undefined, refreshToken: string) {
    return this.edit(home, refreshToken, (entry) => {
      const cleaned = cleanName(name);
      if (cleaned) entry.chosenName = cleaned;
      else delete entry.chosenName;
    });
  }

  // The name of the home itself, for when it is not connected.
  learn(home: string, name: string | undefined, refreshToken: string) {
    return this.edit(home, refreshToken, (entry) => {
      const cleaned = cleanName(name);
      if (cleaned) entry.name = cleaned;
    });
  }

  // Says whether the person was not offered one before, in any window.
  offerAddress(home: string, refreshToken: string) {
    return this.edit(home, refreshToken, (entry) => {
      if (entry.offeredAddress) return false;
      entry.offeredAddress = true;
      return;
    });
  }

  // Whether the person still has to hear that this saved home shares its name.
  tellSharedName(home: string, others: string[]) {
    return this.change(async (entries) => {
      const entry = entries.find((item) => item.home === home);
      if (!entry || entry.toldSharedName) return false;
      for (const item of entries)
        if (item === entry || others.includes(item.home))
          item.toldSharedName = true;
      await this.save(entries);
      return true;
    });
  }

  // A new login can replace the selected session while a prompt is open.
  // Leave the replacement and its local state intact.
  forget(home: string, refreshToken: string) {
    return this.change(async (entries) => {
      const entry = find(entries, { home, refreshToken });
      if (!entry) return;
      await this.save(entries.filter((item) => item !== entry));
      return entry;
    });
  }
}
