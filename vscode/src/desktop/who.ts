import { fingerprint } from "../connection/account.ts";
import { type Address, homeURL } from "../connection/home.ts";
import type { Remote } from "../connection/session.ts";
import { can } from "../protocol/capabilities.ts";
import type { HomeIdentity } from "./homes.ts";

export type Answer = {
  told: HomeIdentity;
  // Whether it remembers the start that was asked about. Not there when it
  // could not tell.
  knows?: boolean;
  // Where the home thinks it can be reached. Only ever a suggestion.
  addresses: Address[];
};

const made = (value: unknown): value is string =>
  typeof value === "string" && /^[\da-f]{32}$/.test(value);

function usable(value: unknown) {
  if (typeof value !== "string") return [];
  try {
    return [homeURL(value)];
  } catch {
    return [];
  }
}

// An older Spook cannot say which home it is in, and then nothing is known.
export async function whoIs(
  { client, address }: Pick<Remote, "client" | "address">,
  seen?: string,
): Promise<Answer | undefined> {
  if (!can({ client }, "editor.addresses")) return;
  const [answer, user] = await Promise.all([
    client.request<{
      id?: unknown;
      start?: unknown;
      knows?: unknown;
      addresses?: unknown;
    }>("spook/editor/addresses", seen ? { seen } : {}),
    client.request<{ id?: unknown }>("auth/current_user"),
  ]);
  const { id, start, knows, addresses } = answer ?? {};
  if (!made(id) || !made(start) || !made(user?.id)) return;
  return {
    told: { id, start, address, who: await fingerprint(id, user.id) },
    ...(typeof knows === "boolean" && { knows }),
    addresses: Array.isArray(addresses)
      ? [...new Set(addresses.slice(0, 16).flatMap(usable))]
      : [],
  };
}

// Whether this is the home from last time, as far as it can tell itself.
export function remembers({ told, knows }: Answer, before: HomeIdentity) {
  return told.start === before.start || knows === true;
}
