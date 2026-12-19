import { displayName } from "../../connection/home.ts";

export type DomainTitles = Record<string, unknown> | undefined;

export function readableKey(key: string) {
  const words = key.replaceAll("_", " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function domainName(domain: string, titles?: DomainTitles) {
  const name = displayName(titles?.[`component.${domain}.title`], "");
  return name && name !== domain ? name : readableKey(domain);
}
