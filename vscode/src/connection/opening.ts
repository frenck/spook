import { type ExtensionContext, Uri, workspace } from "vscode";

import { timed } from "../log.ts";
import { manifestOf } from "../manifest.ts";
import type { Opening } from "../protocol/client.ts";
import type { Contract } from "../protocol/compatibility.ts";
import { errorCode } from "../protocol/values.ts";
import { type Address, homeURL, studioHome } from "./home.ts";
import type { Access, ConnectionHost } from "./host.ts";
import { wantsAnotherAddress } from "./reasons.ts";
import { mayPass } from "./reconnect.ts";
import { connectHome, type Place, type Session } from "./session.ts";

// What it takes to open the connection of this window.
export type ConnectionTools = {
  context: ExtensionContext;
  host: ConnectionHost;
  session: Session;
};

// What this extension can talk about with Spook in a home.
export async function ownContract({
  extensionUri,
}: ExtensionContext): Promise<Contract> {
  const bytes = await workspace.fs.readFile(
    Uri.joinPath(extensionUri, "dist/contract.json"),
  );
  return JSON.parse(new TextDecoder().decode(bytes)) as Contract;
}

export function ownVersion(context: ExtensionContext) {
  return manifestOf(context).version;
}

export function partsOf(access?: Access): Partial<Exclude<Access, string>> {
  return typeof access === "string" ? { token: access } : (access ?? {});
}

type Usable = Exclude<Access, string>;

function usable(access?: Access): Usable | undefined {
  const { token, ...rest } = partsOf(access);
  return token ? { ...rest, token } : undefined;
}

export function renewSignIn(
  host: ConnectionHost,
  home: string,
  signal: AbortSignal,
  at?: Address,
  except?: readonly Address[],
) {
  return timed(
    "renew sign-in",
    () => host.refresh(home, signal, at, except),
    signal,
  );
}

export function switchSession(
  session: Session,
  ...[open, signal, watch]: Parameters<Session["switchTo"]>
) {
  return timed("connect", () => session.switchTo(open, signal, watch), signal);
}

// A connection to a home that may turn out to be another one.
export async function openHome(
  host: ConnectionHost,
  place: Place,
  token: string,
  opening: Opening,
  attempt: { login: boolean; asked: boolean; signal: AbortSignal },
) {
  const remote = await connectHome(place, token, opening, host.socket);
  try {
    await host.recognise?.(remote, attempt);
  } catch (error) {
    remote.client.close();
    throw error;
  }
  return remote;
}

// Connects with the sign-in that is saved, so without any question.
export async function openSaved(
  { context, host, session }: ConnectionTools,
  home: string,
  signal: AbortSignal,
) {
  const { desktop, studio } = host;
  if (desktop && !workspace.isTrusted) return;
  const version = ownVersion(context);

  if (home === studioHome) {
    if (!studio || !workspace.isTrusted) return;
    const contract = await ownContract(context);
    if (signal.aborted) return;
    return switchSession(
      session,
      (closed) => studio({ version, contract, closed, signal }),
      signal,
    );
  }

  const contract = await ownContract(context);
  const open = ({ token, address = homeURL(home), watch }: Usable) =>
    switchSession(
      session,
      (closed) =>
        openHome(
          host,
          { home, address },
          token,
          { version, contract, closed, signal },
          { login: false, asked: false, signal },
        ),
      signal,
      watch,
    );

  const tried: Address[] = [];
  let refusal: unknown;
  let access = usable(await renewSignIn(host, home, signal));
  while (access && !signal.aborted)
    try {
      return await open(access);
    } catch (error) {
      if (signal.aborted) throw error;
      if (wantsAnotherAddress(errorCode(error))) refusal ??= error;
      // After a refusal, one that does not answer is no reason to stop.
      else if (!refusal || !(error instanceof Error && mayPass(error)))
        throw error;

      tried.push(access.address ?? homeURL(home));
      // Without another address that answers, the refusal is what to tell.
      const next = await renewSignIn(
        host,
        home,
        signal,
        undefined,
        tried,
      ).catch(() => undefined);
      access = usable(next);
      if (!access || tried.includes(access.address ?? homeURL(home)))
        throw refusal;
    }
}
