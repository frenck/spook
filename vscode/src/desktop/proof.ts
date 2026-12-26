import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import type { Address } from "../connection/home.ts";
import { HomeProblem } from "../connection/home-problem.ts";
import { t } from "../i18n.ts";
import { CodedError } from "../protocol/values.ts";
import { homeFetch } from "./pass.ts";

// Over plain HTTP, whoever has the address of a home can take its place. So a
// home with Spook first shows that it knows the sign-in, without either side
// sending it. Every question is new, is about one address, and is told apart
// from an answer. What passes everything on to the real home gets through. The
// proof and the sign-in are also two connections, so a device that takes over
// the name of the home in between gets the sign-in. Only HTTPS stops both.
const question = "spook editor proof: question";
const answer = "spook editor proof: answer";
const longest = 1024;

function sign(token: string, label: string, nonce: string, address: Address) {
  return createHmac("sha256", token)
    .update([label, nonce, address].join("\n"))
    .digest();
}

function unproven(address: Address) {
  return new HomeProblem(
    "unproven",
    t(
      "{0} could not prove that it is your home, so Spook did not send your sign-in there. Your sign-in may have ended, Spook may not be running in Home Assistant, or another device may have this address now.",
      address,
    ),
  );
}

// Whoever answers is a stranger until the proof is right.
async function start(response: Response) {
  const reader = response.body?.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > longest) {
      await reader.cancel();
      return;
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString();
}

function proofIn(text: string | undefined) {
  try {
    const { proof } = JSON.parse(text ?? "") as { proof?: unknown };
    if (typeof proof === "string" && /^[\da-f]{64}$/.test(proof))
      return Buffer.from(proof, "hex");
  } catch {
    // A page of something else.
  }
  return undefined;
}

export async function prove(
  address: Address,
  token: string,
  signal: AbortSignal,
) {
  const nonce = randomBytes(32).toString("hex");
  const response = await homeFetch(new URL("api/spook/editor/proof", address), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      nonce,
      address,
      proof: sign(token, question, nonce, address).toString("hex"),
    }),
    redirect: "manual",
    credentials: "omit",
    signal,
  });
  // Home Assistant is on its way out, or a proxy has nothing behind it.
  if (response.status >= 500) {
    await response.body?.cancel();
    throw new CodedError("disconnected", t("Home Assistant unavailable"));
  }
  const proof = response.ok ? proofIn(await start(response)) : undefined;
  if (!response.ok) await response.body?.cancel();
  if (!proof || !timingSafeEqual(proof, sign(token, answer, nonce, address)))
    throw unproven(address);
}
