import type { Remote } from "../src/connection/session.ts";

type Client = Remote["client"];

// What a connected home answers to a request or a subscription.
type Answer = (...asked: any) => unknown;

// A connected home, with what a test wants to know or do on top. A home that is
// not asked anything needs no `request`, one that is not listened to no
// `subscribe`.
export function fakeRemote({
  home = "https://house.example/",
  capabilities = [],
  request,
  subscribe,
  client = {},
  ...own
}: {
  capabilities?: string[];
  request?: Answer;
  subscribe?: Answer;
  client?: { [Name in keyof Client]?: unknown };
} & { [Name in Exclude<keyof Remote, "client">]?: unknown } = {}) {
  return {
    home,
    address: home,
    client: { result: { capabilities }, request, subscribe, ...client },
    ...own,
  } as unknown as Remote;
}
