import mdns from "multicast-dns";
import { homeURL } from "./connection.ts";

const service = "_home-assistant._tcp.local";
export type Home = { home: string; name?: string };

export function advertisedHome(
  name: string,
  fields: (string | Buffer)[],
): Home | undefined {
  const values = new Map<string, string>();
  for (const field of fields) {
    const text = field.toString();
    const split = text.indexOf("=");
    if (split > 0) values.set(text.slice(0, split), text.slice(split + 1));
  }
  const label = (values.get("location_name") || name)
    .replace(/[\p{Cc}\p{Cf}]|\$\(/gu, "")
    .trim()
    .slice(0, 100);
  const candidates: string[] = [];
  for (const key of ["internal_url", "external_url", "base_url"]) {
    const value = values.get(key);
    if (!value) continue;
    try {
      candidates.push(homeURL(value));
    } catch {
      /* Ignore unusable advertisements. */
    }
  }
  const home =
    candidates.find((url) => url.startsWith("https:")) ?? candidates[0];
  return home ? { home, name: label } : undefined;
}

export function discover(found: (home: Home) => void, finished: () => void) {
  const dns = mdns();
  const asked = new Set<string>();
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timeout);
    clearTimeout(retry);
    dns.removeAllListeners("response");
    dns.destroy();
  };
  const finish = () => {
    if (!stopped) {
      stop();
      finished();
    }
  };
  const query = () => dns.query(service, "PTR");
  const timeout = setTimeout(finish, 4500);
  const retry = setTimeout(query, 1500);
  dns.on("error", finish);
  dns.on("response", (packet) => {
    const records = [...packet.answers, ...packet.additionals];
    for (const record of records) {
      if (record.type === "OPT" || record.ttl === 0) continue;
      if (
        record.type === "PTR" &&
        record.name.toLowerCase() === service &&
        record.data.toLowerCase().endsWith("." + service) &&
        !records.some((r) => r.type === "TXT" && r.name === record.data) &&
        !asked.has(record.data) &&
        asked.size < 64
      ) {
        asked.add(record.data);
        dns.query(record.data, "TXT");
      }
      if (
        record.type !== "TXT" ||
        !record.name.toLowerCase().endsWith("." + service)
      )
        continue;
      const item = advertisedHome(
        record.name.slice(0, -service.length - 1),
        Array.isArray(record.data) ? record.data : [record.data],
      );
      if (item) found(item);
    }
  });
  query();
  return stop;
}
