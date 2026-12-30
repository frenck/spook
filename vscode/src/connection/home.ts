import { t } from "../i18n.ts";
declare const reachable: unique symbol;

// Where a home can be reached. What a home is known by here, its key, is only a
// string: often the address it was first saved with, and maybe one that is not
// of this home any more. Whatever sends something to a home takes an address,
// so a key never becomes a destination by accident.
export type Address = string & { readonly [reachable]: true };

// A stable profile key for the bundled home. Never a network destination.
export const studioHome = "https://studio-code-server.invalid/" as Address;

// The key of a home at an address that already is the key of another one.
export function madeUpKey() {
  return `https://${crypto.randomUUID()}.invalid/`;
}

export function homeHost(home: string) {
  return home === studioHome ? "Studio Code Server" : new URL(home).host;
}

// The name is what the home calls itself. Another one can be chosen for it on
// this device. Texts take neither: `home-name.ts` says what a home is called.
export type Home = {
  home: string;
  name?: string;
  chosenName?: string;
  // Where it is, in the order the person chose. Texts show the first one.
  addresses?: readonly Address[];
  // The person asked for this address, so no other one is tried.
  only?: Address;
  // One that is about to go, or that the home refused, so the home has to
  // answer at another one.
  except?: readonly Address[];
};

// A home that was found on the network can be one that is known already, by
// any of its addresses.
export function sameHome(known: Home, { home, only }: Home) {
  if (!only) return known.home === home;
  const addresses: readonly string[] = known.only
    ? [known.only]
    : (known.addresses ?? [known.home]);
  return addresses.includes(only);
}

export function loopback({ hostname }: URL) {
  return ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}

// A name without a dot only resolves through the network the person is on, so
// it is as local as `.local` is. With a dot at the end it is a name on the
// internet.
const localName = /^[^.:[\]]+$|\.(?:local|lan|home|internal|home\.arpa)$/;
const localIPv4 = /^(?:10\.\d+|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+$/;
const localIPv6 = /^\[(?:f[cd][\da-f]{2}|fe[89ab][\da-f]):/;
const local = [localName, localIPv4, localIPv6];
// Tailscale and NetBird use the ones that start with 100. An internet provider
// can too, so nothing here says that there is a tunnel. Tailscale has `.ts.net`
// as well, and serves what it opens to the internet over HTTPS only.
const inVPN = /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$|\.ts\.net$/;

// Plain HTTP to one of these stays on the network of the person, or in their VPN.
export function plainLAN(url: URL) {
  const { hostname } = url;
  return (
    url.protocol === "http:" &&
    !loopback(url) &&
    [...local, inVPN].some((names) => names.test(hostname))
  );
}

// Whether a home at this address can also be there on another network.
export function worksElsewhere(address: Address) {
  const url = new URL(address);
  return (
    inVPN.test(url.hostname) ||
    (url.protocol === "https:" &&
      !loopback(url) &&
      !local.some((names) => names.test(url.hostname)))
  );
}

export class IngressAddressError extends Error {
  constructor() {
    super(
      t(
        "Enter the Home Assistant base address. An app ingress link contains a private session path.",
      ),
    );
  }
}

export function homeURL(address: string): Address {
  let url: URL;
  let path: string;
  try {
    url = new URL(address);
    path = decodeURIComponent(url.pathname);
  } catch {
    // URL parser exceptions can include the original input.
    throw new Error(t("Invalid Home Assistant address"));
  }
  // Proxies can encode the same path more than once. Inspect the ASCII
  // escapes without rewriting the URL or rejecting a literal percent sign.
  for (let depth = 1; ; depth++) {
    if (/\/api\/+hassio_ingress(?:\/|$)/i.test(path.replaceAll("\\", "/")))
      throw new IngressAddressError();
    if (!/%[0-7][\da-f]/i.test(path)) break;
    if (depth === 4) throw new Error(t("Invalid Home Assistant address"));
    path = path.replace(/%([0-7][\da-f])/gi, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    );
  }
  const local = loopback(url) || plainLAN(url);
  if (
    (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
    url.username ||
    url.password ||
    url.href.includes("?") ||
    url.href.includes("#")
  ) {
    throw new Error(t("Invalid Home Assistant address"));
  }
  url.pathname = url.pathname.replace(/\/+$/, "") + "/";
  return url.href as Address;
}

// Explicit confirmations distinguish homes behind one proxy. Older workspace
// links can predate validation of private Ingress addresses.
export function confirmationAddress(home: string) {
  if (home === studioHome) return homeHost(home);
  try {
    return homeURL(home);
  } catch {
    return t("Invalid Home Assistant address");
  }
}

export function endpoint(address: Address): string {
  if (address === studioHome)
    throw new Error(t("This home requires Studio Code Server."));
  const url = new URL("api/websocket", homeURL(address));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}

export function displayName(value: unknown, fallback: string) {
  if (typeof value !== "string" || !value.trim()) return fallback;

  // `$(` starts an icon. What is left of two of them can be one again.
  const shown = value.replace(/[\p{Cc}\p{Cf}]/gu, "").replaceAll("$(", "");
  return (shown.includes("$(") ? shown.replaceAll("$", "") : shown)
    .trim()
    .slice(0, 120);
}
