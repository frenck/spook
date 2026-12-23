import { t } from "../i18n.ts";
// A stable profile key for the bundled home. Never a network destination.
export const studioHome = "https://studio-code-server.invalid/";

export function homeHost(home: string) {
  return home === studioHome ? "Studio Code Server" : new URL(home).host;
}

export type Home = { home: string; name?: string };

export function loopback({ hostname }: URL) {
  return ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}

// A name without a dot only resolves through the network somebody is on, so it
// is as local as `.local` is. With a dot at the end it is a name on the internet.
export function plainLAN(url: URL) {
  return (
    url.protocol === "http:" &&
    !loopback(url) &&
    (url.hostname.endsWith(".local") ||
      /^[^.:[\]]+$/.test(url.hostname) ||
      /^(?:10\.\d+|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(
        url.hostname,
      ))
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

export function homeURL(address: string): string {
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
    path = path.replace(/%([0-7][\da-f])/gi, (_, hex) =>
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
  return url.href;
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

export function endpoint(address: string): string {
  const home = homeURL(address);
  if (home === studioHome)
    throw new Error(t("This home requires Studio Code Server."));
  const url = new URL("api/websocket", home);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}

export function displayName(value: unknown, fallback: string) {
  return typeof value === "string" && value.trim()
    ? value
        .replace(/[\p{Cc}\p{Cf}]|\$\(/gu, "")
        .trim()
        .slice(0, 120)
    : fallback;
}

// The friendly name is one display segment. The URI authority identifies the document.
export function homeBreadcrumb(home: string, connected?: Home) {
  const name = displayName(
    connected?.home === home ? connected.name : undefined,
    "",
  )
    .replace(/[/\\]+/g, "∕")
    .trim();
  return name && name !== "." && name !== ".." ? name : homeHost(home);
}
