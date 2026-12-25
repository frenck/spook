import type { SecretStorage } from "vscode";

import type { Address, Home } from "../connection/home.ts";
import { cleanName } from "../connection/home-name.ts";
import { withHomeLock } from "./home-lock.ts";
import type { Session } from "./oauth.ts";

// What Spook in a home told about it over a connection of an administrator.
export type Told = {
  id: string;
  // Who signed in, as a fingerprint that is the same at every address.
  who: string;
  // Which start of the home this was, and through which address.
  start: string;
  address: Address;
};

export type Saved = Omit<Home, "only" | "except"> &
  Session & {
    // Somebody allowed plain HTTP at these addresses for good. It lives with
    // the sign-in, so signing out or forgetting the home forgets it too.
    allowsHTTP?: Address[];
    // Somebody heard that this home shares its name with another one.
    toldSharedName?: boolean;
    told?: Told;
    // Homes with the same ID that somebody wants to keep apart.
    apart?: string[];
    // Homes that are part of this one from now on, until everything they had
    // on this device has moved here. Their sign-in still has to be revoked.
    joining?: Joining[];
  };

export type Joining = { home: string } & Session;

// A home that never got another address has its key for one. A home has none
// when another home took over the only one it had.
export function addressesOf({
  home,
  addresses,
}: Pick<Saved, "home" | "addresses">) {
  return addresses ?? [home as Address];
}

export function allowsHTTP({ allowsHTTP }: Saved, address: Address) {
  return Array.isArray(allowsHTTP) && allowsHTTP.includes(address);
}

const has = (saved: Saved, address: Address) =>
  addressesOf(saved).includes(address);

function leaveOut(
  entry: Saved,
  list: "allowsHTTP" | "unproven",
  address: Address,
) {
  const left = entry[list]?.filter((item) => item !== address);
  if (left?.length) entry[list] = left;
  else delete entry[list];
}

// What somebody allowed at an address goes with it.
function takeOut(entry: Saved, address: Address) {
  entry.addresses = addressesOf(entry).filter((item) => item !== address);
  leaveOut(entry, "allowsHTTP", address);
  leaveOut(entry, "unproven", address);
}

function shown(saved: Saved): Home {
  const { home, name, chosenName } = saved;
  return { home, name, chosenName, addresses: addressesOf(saved) };
}

export const sessionKey = "spook.session";
type Storage = Pick<SecretStorage, "get" | "store" | "delete">;
let writes = Promise.resolve();

export class Homes {
  private readonly secrets: Storage;
  constructor(secrets: Storage) {
    this.secrets = secrets;
  }
  private async all(): Promise<Saved[]> {
    const raw = await this.secrets.get(sessionKey);
    if (!raw) return [];
    const data = JSON.parse(raw);
    // The first OAuth build stored a single session.
    return Array.isArray(data) ? data : [data];
  }
  private async save(entries: Saved[]) {
    if (entries.length)
      await this.secrets.store(sessionKey, JSON.stringify(entries));
    else await this.secrets.delete(sessionKey);
  }
  // Every home shares one secret. Serialize the entire read-modify-write
  // operation, including the session check made after a departure prompt.
  private change<T>(apply: (entries: Saved[]) => Promise<T>) {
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
        current: async () => {
          const saved = await this.get(home);
          return saved?.refreshToken === refreshToken ? saved : undefined;
        },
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
  // Somebody signed in to this home, through this address. What else is known
  // about the home by now stays, also when that changed during the sign-in.
  update(
    home: string,
    session: Omit<Saved, "home">,
    address = home as Address,
  ) {
    return this.change(async (entries) => {
      const before = entries.find((entry) => entry.home === home);
      const others = entries.filter((entry) => entry !== before);
      const entry: Saved = {
        ...(before ?? (address !== home && { addresses: [address] })),
        ...session,
        home,
      };
      const taken = others.some((item) => has(item, address));
      // It was nobody's when somebody went to the browser. An address is of
      // one home, so this new one cannot be saved any more.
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
    expectedRefreshToken: string,
    apply: (entry: Saved) => void | false,
  ) {
    return this.change(async (entries) => {
      const entry = entries.find(
        (item) =>
          item.home === home && item.refreshToken === expectedRefreshToken,
      );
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
  recognise(home: string, refreshToken: string, told: Told) {
    return this.edit(home, refreshToken, (entry) => {
      entry.told = told;
      entry.proves = true;
    });
  }

  keepApart(home: string, refreshToken: string, others: string[]) {
    return this.edit(home, refreshToken, (entry) => {
      entry.apart = [...new Set([...(entry.apart ?? []), ...others])];
    });
  }

  // These change one address in the list as it is by now. Another window can
  // have changed the rest of it since somebody looked. They say whether the
  // home still had this sign-in, and this could be done.

  // Until it proved once that it knows the sign-in, an address is not trusted
  // with it. An address is of one home, so `from` is the one that loses it.
  addAddress(
    home: string,
    refreshToken: string,
    address: Address,
    { proven = false, from }: { proven?: boolean; from?: string } = {},
  ) {
    return this.change(async (entries) => {
      const entry = entries.find(
        (item) => item.home === home && item.refreshToken === refreshToken,
      );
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

  // Another home answers at an address of this one, and somebody signed in to
  // it. It is saved next to this one, which keeps everything but the address.
  makeRoom(old: Pick<Saved, "home" | "refreshToken">, fresh: Saved) {
    return this.change(async (entries) => {
      const entry = entries.find(
        (item) =>
          item.home === old.home && item.refreshToken === old.refreshToken,
      );
      if (!entry) return false;
      for (const address of addressesOf(fresh)) takeOut(entry, address);
      await this.save([fresh, ...entries]);
      return true;
    });
  }

  // One home from here on, with the sign-in of the first. This one write
  // decides it, for both sign-ins somebody was asked about. What the other one
  // had moves after that, and `joining` is there until all of it did.
  join(
    into: Pick<Saved, "home" | "refreshToken">,
    from: Pick<Saved, "home" | "refreshToken">,
  ) {
    return this.change(async (entries) => {
      const [entry, other] = [into, from].map((asked) =>
        entries.find(
          (item) =>
            item.home === asked.home &&
            item.refreshToken === asked.refreshToken,
        ),
      );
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

      const { home, clientId, refreshToken, proves } = other;
      entry.joining = [
        ...(entry.joining ?? []),
        ...(other.joining ?? []),
        { home, clientId, refreshToken, ...(proves && { proves }) },
      ];
      await this.save(entries.filter((item) => item !== other));
      return true;
    });
  }

  // Everything of that home is with this one now.
  joined(home: string, from: string) {
    return this.change(async (entries) => {
      const entry = entries.find((item) => item.home === home);
      const left = entry?.joining?.filter((item) => item.home !== from);
      if (!entry?.joining || left!.length === entry.joining.length) return;
      if (left!.length) entry.joining = left;
      else delete entry.joining;
      await this.save(entries);
    });
  }

  // Keeps the session and its place in the list. Without a name, the home goes
  // by its own again. Returns false when the home is not remembered.
  rename(home: string, name?: string, expectedRefreshToken?: string) {
    return this.change(async (entries) => {
      const entry = entries.find((item) => item.home === home);
      if (
        !entry ||
        (expectedRefreshToken !== undefined &&
          entry.refreshToken !== expectedRefreshToken)
      )
        return false;

      const cleaned = cleanName(name);
      if (cleaned) entry.chosenName = cleaned;
      else delete entry.chosenName;

      await this.save(entries);
      return true;
    });
  }

  // The name of the home itself, for when it is not connected.
  learn(home: string, name: string | undefined, expectedRefreshToken: string) {
    return this.change(async (entries) => {
      const entry = entries.find(
        (item) =>
          item.home === home && item.refreshToken === expectedRefreshToken,
      );
      const cleaned = cleanName(name);
      if (!entry || !cleaned || entry.name === cleaned) return;
      entry.name = cleaned;
      await this.save(entries);
    });
  }

  // Whether nobody heard yet that this saved home shares its name.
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
  forget(home: string, expectedRefreshToken?: string) {
    return this.change(async (entries) => {
      const entry = entries.find((item) => item.home === home);
      if (
        !entry ||
        (expectedRefreshToken !== undefined &&
          entry.refreshToken !== expectedRefreshToken)
      )
        return;
      await this.save(entries.filter((item) => item !== entry));
      return entry;
    });
  }
}
