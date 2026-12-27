import { type ConnectionProbe, isInTheWay } from "../connection/diagnosis.ts";
import { type Address, loopback } from "../connection/home.ts";
import { CodedError } from "../protocol/values.ts";
import {
  addressesOf,
  allowsHTTP,
  type Homes,
  type SavedHome,
} from "./homes.ts";

// A home that is near answers well before the next one gets its turn.
const headStart = 250;
// What comes later in the list may answer sooner. Wait this long for the ones
// before it, and not for one that is not there at all.
const patience = 1000;

// Where a saved sign-in may go without a question from the person. On every
// address without HTTPS, the home first proves who it is.
export function byItself(saved: SavedHome, address: Address) {
  const url = new URL(address);
  return (
    url.protocol === "https:" || loopback(url) || allowsHTTP(saved, address)
  );
}

// Any address that takes a sign-in without a question will do.
export async function mayResume(homes: Pick<Homes, "get">, home: string) {
  const saved = await homes.get(home);
  return (
    !!saved && addressesOf(saved).some((address) => byItself(saved, address))
  );
}

// The addresses that answer, one after the other. A caller that takes the next
// one had no use for the ones before it. It fails when no address answers, or
// no other one.
export async function* inTurn(
  addresses: readonly Address[],
  probe: ConnectionProbe,
  signal: AbortSignal,
) {
  let left = addresses;
  while (left.length) {
    const found = await answering(left, probe, signal);
    yield* found;
    left = left.filter((address) => !found.includes(address));
  }
}

// Which of the addresses of a home answer now, in their own order. Looking
// sends nothing of a sign-in. Without any answer, the first failure is told, or
// the last one where it is clear what is in the way.
export function answering(
  addresses: readonly Address[],
  probe: ConnectionProbe,
  signal: AbortSignal,
  wait = { headStart, patience },
): Promise<Address[]> {
  const looking = new AbortController();
  const stop = AbortSignal.any([signal, looking.signal]);
  const answers = new Map<Address, boolean>();
  const failures: unknown[] = [];

  return new Promise<Address[]>((resolve, reject) => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    function finish() {
      const found = addresses.filter((address) => answers.get(address));
      if (found.length) resolve(found);
      else
        reject(
          failures.filter(isInTheWay).at(-1) ??
            failures.find(Boolean) ??
            new Error("No address answered"),
        );
    }
    function heard(address: Address, there: boolean) {
      answers.set(address, there);
      if (answers.size === addresses.length) return finish();
      if (!there) return;
      const first = addresses.find((item) => answers.get(item) !== false);
      if (first === address) return finish();
      timers.push(setTimeout(finish, wait.patience));
    }

    signal.addEventListener("abort", () => reject(signal.reason), {
      once: true,
      signal: looking.signal,
    });
    addresses.forEach((address, index) => {
      timers.push(
        setTimeout(() => {
          probe(address, stop).then(
            (result) => {
              if (result !== "upgraded")
                failures[index] = new CodedError("disconnected");
              heard(address, result === "upgraded");
            },
            (error: unknown) => {
              failures[index] = error;
              heard(address, false);
            },
          );
        }, index * wait.headStart),
      );
    });
    looking.signal.addEventListener("abort", () =>
      timers.forEach(clearTimeout),
    );
  }).finally(() => looking.abort());
}
