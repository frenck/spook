import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import { Readable } from "node:stream";

import type { Address } from "../connection/home.ts";
import { HomeProblem } from "../connection/home-problem.ts";
import { t } from "../i18n.ts";
import { CodedError, errorCode } from "../protocol/values.ts";

// As it was in the file, in base64.
export type ClientCertificate = {
  file: string;
  password: string;
  expires: number;
};

// What gets Spook past something in front of a home, like a proxy that asks for
// more than Home Assistant does. It only goes to the address it was given for.
export type Pass = {
  certificate?: ClientCertificate;
  headers?: Record<string, string>;
};

let saved = new Map<string, Pass>();
// For an address that no home has yet. The first connection to it needs the
// pass already, and until that works nothing of it is written down.
const unsaved = new Map<string, Pass>();

// Everything that reads the saved homes tells it here. So a change in another
// window counts from the next request on.
export function knowPasses(passes: (readonly [Address, Pass])[]) {
  saved = new Map(passes);
  for (const address of saved.keys()) unsaved.delete(address);
}

export function passAt(address: Address): Pass {
  return saved.get(address) ?? unsaved.get(address) ?? {};
}

export function keepPass(address: Address, pass: Pass) {
  (saved.has(address) ? saved : unsaved).set(address, pass);
}

export const isEmpty = ({ certificate, headers = {} }: Pass) =>
  !certificate && !Object.keys(headers).length;

// Every address ends with a slash, so this never matches another host or port.
function addressOf(url: string | URL) {
  const target = new URL(url).href.replace(/^wss:/, "https:");
  if (!target.startsWith("https:")) return;
  return [...saved.keys(), ...unsaved.keys()]
    .filter((address) => target.startsWith(address))
    .sort((one, other) => other.length - one.length)[0] as Address | undefined;
}

// What goes along with a request or a WebSocket to this place, in the form that
// the network modules of Node take. Nothing, for nearly every home.
export function passOptions(url: string | URL) {
  const address = addressOf(url);
  const pass = address && passAt(address);
  if (!pass || isEmpty(pass)) return;
  const { certificate, headers } = pass;
  if (!certificate) return { headers };

  // The other side often only hangs up, and that says nothing.
  if (certificate.expires <= Date.now())
    throw new HomeProblem(
      "expired_certificate",
      t(
        "The client certificate for {0} has expired. Choose another one.",
        address,
      ),
      { address, ways: ["certificate"] },
    );

  const file = Buffer.from(certificate.file, "base64");
  return {
    headers,
    // At its most detailed level, VS Code logs the options of a connection. It
    // does not look inside a list, and it does show a password next to one.
    pfx: [{ buf: file, passphrase: certificate.password }],
    // Node goes on with an open connection when its options look the same, and
    // it does not look inside a list either. This makes every file another one.
    sessionIdContext: createHash("sha256")
      .update(file)
      .digest("hex")
      .slice(0, 32),
  };
}

// An error of the system can quote what was sent.
function withoutText(error: unknown) {
  const code = errorCode(error);
  return new TypeError("fetch failed", {
    cause: typeof code === "string" ? new CodedError(code) : undefined,
  });
}

// The `fetch` of VS Code leaves a client certificate out.
async function fetchWithPass(
  url: string | URL,
  init: RequestInit,
  { headers, ...certificate }: NonNullable<ReturnType<typeof passOptions>>,
) {
  const { redirect, signal } = init;
  // This also knows what belongs to a body, like its type.
  const request = new Request(url, init);
  const body = Buffer.from(await request.arrayBuffer());
  // These names are all in small letters, so the last one with a name counts.
  const all = new Map([...new Headers(headers), ...request.headers]);
  all.set("accept-encoding", "identity");

  const answer = await new Promise<IncomingMessage>((resolve, reject) => {
    const sent = https.request(url, {
      ...certificate,
      method: request.method,
      headers: Object.fromEntries(all),
      signal: signal ?? undefined,
    });
    // Stopping halfway the answer gets here too, when nobody waits any more.
    sent.on("error", (error) =>
      reject(signal?.aborted ? (signal.reason as Error) : withoutText(error)),
    );
    sent.on("response", resolve);
    sent.end(body);
  });

  const { statusCode: status = 0 } = answer;
  // Where this leads to never gets the pass, whatever the caller asked for.
  if (status >= 300 && status < 400 && redirect !== "manual") {
    answer.destroy();
    throw new TypeError("fetch failed");
  }
  const empty = [204, 205, 304].includes(status);
  if (empty) answer.resume();
  return new Response(
    empty ? null : (Readable.toWeb(answer) as ReadableStream<Uint8Array>),
    { status },
  );
}

// The way out for every request to a home from VS Code on a computer. A home
// without a pass has the same `fetch` as ever.
export async function homeFetch(url: string | URL, init: RequestInit) {
  const pass = passOptions(url);
  return pass ? fetchWithPass(url, init, pass) : fetch(url, init);
}
