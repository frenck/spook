// A stable profile key for the bundled home. Never a network destination.
export const studioHome = "https://studio-code-server.invalid/";

export function homeHost(home: string) {
  return home === studioHome ? "Studio Code Server" : new URL(home).host;
}

export type Home = { home: string; name?: string };

export function plainLAN(url: URL) {
  return (
    url.protocol === "http:" &&
    (url.hostname.endsWith(".local") ||
      /^(?:10\.\d+|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(
        url.hostname,
      ))
  );
}

export function homeURL(address: string): string {
  const url = new URL(address);
  const local =
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || plainLAN(url);
  if (
    (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("Invalid Home Assistant address");
  }
  url.pathname = url.pathname.replace(/\/+$/, "") + "/";
  return url.href;
}

export function endpoint(address: string): string {
  const home = homeURL(address);
  if (home === studioHome)
    throw new Error("This home requires Studio Code Server.");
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
