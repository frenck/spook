import { shorten } from "../editor/drafts/shorten.ts";
import { t } from "../i18n.ts";
import {
  type Address,
  confirmationAddress,
  displayName,
  type Home,
  homeHost,
  homeURL,
  studioHome,
} from "./home.ts";

// What a home is called. There is one rule, and every text uses it: the name,
// with the address behind it as soon as two homes here have the same name. The
// name is the one the person chose for it in VS Code, or else its own.

// The homes that are signed in to on this device, and the one that connected
// last. Those are the homes a person can mix up.
let saved: readonly Home[] = [];
let connected: string | undefined;
// Where that connection goes.
let through: Address | undefined;
// Where a home is that has a key without an address, and is not saved yet.
const places = new Map<string, Address>();
// Homes that turned out to be another one here, and which one.
let joined: Readonly<Record<string, string>> = {};
// What homes that connected in this window call themselves.
const said = new Map<string, string | undefined>();
const listeners = new Set<() => void>();

// A line break would push the rest of a text away. The other characters that
// do not belong in a name go in `displayName`.
export function cleanName(name: unknown) {
  return typeof name === "string"
    ? displayName(name.replace(/\s+/g, " "), "")
    : "";
}

function hostOf(home: string) {
  try {
    return homeHost(home);
  } catch {
    return t("Invalid Home Assistant address");
  }
}

function known() {
  const homes = saved.map(({ home }) => home);
  return connected === undefined || homes.includes(connected)
    ? homes
    : [...homes, connected];
}

// With one home, there is no need to say which one it is.
export const severalHomes = () => known().length > 1;

// The one address texts show. It does not change with the connection. A home
// keeps showing the address it is known by for as long as it has that one.
function shownAddress(home: string) {
  const addresses = saved.find((item) => item.home === home)?.addresses;
  if (!addresses?.length) return places.get(home) ?? home;
  return addresses.some((address) => address === home) ? home : addresses[0];
}

// Another home can have taken over the only address of this one.
function hasAddress(home: string) {
  return saved.find((item) => item.home === home)?.addresses?.length !== 0;
}

// Where to go to for this home: the way it is connected now, or else the
// address that texts show.
export function whereIs(home: string) {
  return home === connected && through
    ? through
    : homeURL(shownAddress(joined[home] ?? home));
}

// Short, and still only of this home. Behind one proxy, or on another scheme,
// the host is not enough for that.
export function homeAddress(home: string) {
  if (!hasAddress(home)) return t("no address");
  const address = shownAddress(home);
  const host = hostOf(address);
  return known().some(
    (other) =>
      other !== home &&
      hasAddress(other) &&
      hostOf(shownAddress(other)) === host,
  )
    ? confirmationAddress(address)
    : host;
}

// Only for a text that has the address next to it already.
export function nameBesideAddress(home: string | Home) {
  const { home: key, name } = typeof home === "string" ? { home } : home;
  const entry = saved.find(
    (item) => item.home === key || item.home === joined[key],
  );
  return (
    cleanName(entry?.chosenName) ||
    cleanName(name) ||
    cleanName(said.get(key)) ||
    cleanName(entry?.name) ||
    homeAddress(key)
  );
}

const compared = (name: string) => name.normalize("NFKC").toLowerCase();

// Only an address, until the person connected to it or gave it a name.
export function hasName(home: string) {
  return nameBesideAddress(home) !== homeAddress(home);
}

// For a text about Spook in a home. The app has a Spook of its own, so until its
// home said what it is called, that one is just Home Assistant.
export function nameForSpook(home: string) {
  return home === studioHome && !hasName(home)
    ? "Home Assistant"
    : homeName(home);
}

// The other homes here that show the same name.
export function sameNamed(home: string) {
  const name = compared(nameBesideAddress(home));
  return known().filter(
    (other) => other !== home && compared(nameBesideAddress(other)) === name,
  );
}

// For what stops a home, and for a person who has to be sure which one it is.
export function homeNameAndAddress(home: string | Home, limit = Infinity) {
  const name = nameBesideAddress(home);
  const address = homeAddress(typeof home === "string" ? home : home.home);
  return name === address ? address : `${shorten(name, limit)} (${address})`;
}

// A long name gives way before the address does, which tells the two apart.
export function homeName(home: string | Home, limit = Infinity) {
  return sameNamed(typeof home === "string" ? home : home.home).length
    ? homeNameAndAddress(home, limit)
    : shorten(nameBesideAddress(home), limit);
}

// Names show up on screens that stay open. Those follow.
export function onHomeNames(listener: () => void) {
  listeners.add(listener);
  return {
    dispose() {
      listeners.delete(listener);
    },
  };
}

const everything = () =>
  JSON.stringify([saved, connected, through, joined, [...said]]);

function change(apply: () => void) {
  const before = everything();
  apply();
  if (everything() === before) return;
  for (const listener of [...listeners]) listener();
}

// The homes with a sign-in, each time that list changes. Who is forgotten is
// not told apart from anything any more.
export function knowSavedHomes(homes: readonly Home[]) {
  change(() => {
    const gone = saved.filter(
      ({ home }) => !homes.some((item) => item.home === home),
    );
    for (const { home } of gone) {
      said.delete(home);
      if (connected === home) connected = through = undefined;
    }
    saved = homes.map(({ home, name, chosenName, addresses }) => ({
      home,
      name,
      chosenName,
      addresses,
    }));
  });
}

export function knowConnectedHome({
  home,
  name,
  address,
}: Home & { address?: Address }) {
  change(() => {
    connected = home;
    through = address;
    said.set(home, name);
  });
}

// Before it is connected, a text can already be about it.
export function knowPlace(home: string, address: Address) {
  if (home !== address) places.set(home, address);
}

export function knowJoinedHomes(homes: Readonly<Record<string, string>>) {
  change(() => {
    joined = homes;
  });
}
