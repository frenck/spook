import {
  type Home,
  homeURL,
  madeUpKey,
  studioHome,
} from "../../connection/home.ts";
import type { JoinedHomes } from "../../connection/joined.ts";
import type { Homes } from "../homes.ts";
import { noAddress, notSaved } from "./problems.ts";

function madeUp(home: string) {
  return new URL(home).hostname.endsWith(".invalid");
}

// Which home the person means. An address belongs to the home that has it, and
// is a new home otherwise, whatever it was before.
export async function placeOf(
  requested: Home,
  homes: Homes,
  joined: () => JoinedHomes,
): Promise<Home> {
  if (requested.home === studioHome) return requested;
  const { only, except } = requested;
  const saved = await homes.list();
  // Right after homes were joined, only the sign-in says so.
  const joining = (await homes.saved()).find((item) =>
    item.joining?.some(({ home }) => home === (only ?? requested.home)),
  )?.home;
  // Another window can join homes in the meantime, so this looks last.
  const key = joined()[requested.home] ?? joining ?? requested.home;

  const known = saved.find(({ home, addresses }) =>
    only ? addresses?.includes(only) : home === key,
  );
  if (known && !known.addresses?.length) throw noAddress(known.home);
  if (known)
    return {
      ...known,
      name: known.name ?? requested.name,
      ...(only && { only }),
      ...(except && {
        except,
        addresses: known.addresses?.filter(
          (address) => !except.includes(address),
        ),
      }),
    };

  if (!only) {
    if (madeUp(key)) throw notSaved();
    return { ...requested, home: key, addresses: [homeURL(key)] };
  }
  const taken =
    saved.some(({ home }) => home === only) || !!(joined()[only] ?? joining);
  return { ...requested, home: taken ? madeUpKey() : only, addresses: [only] };
}
