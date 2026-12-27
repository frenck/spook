import { Duplex } from "node:stream";
import { createSecureContext, TLSSocket } from "node:tls";

import type { ClientCertificate } from "./pass.ts";

export type CertificateProblem =
  "wrong_password" | "no_key" | "expired" | "unreadable";

// Node cannot open such a file for us to look into. A connection can, and tells
// what it would show to the other side before it goes anywhere.
function expiryOf(pfx: Buffer, passphrase: string) {
  const secureContext = createSecureContext({ pfx, passphrase });
  const socket = new TLSSocket(new Duplex({ read() {}, write() {} }), {
    secureContext,
  });
  try {
    return Date.parse(socket.getX509Certificate()?.validTo ?? "");
  } finally {
    socket.destroy();
  }
}

// OpenSSL and the BoringSSL in VS Code each have words of their own for this,
// and no codes to tell them apart.
function problemIn(error: unknown): CertificateProblem {
  const { message } = error as Error;
  if (/mac.verify.failure|incorrect.password/i.test(message))
    return "wrong_password";
  return /private key/i.test(message) ? "no_key" : "unreadable";
}

export function readCertificate(
  file: Buffer,
  password: string,
): ClientCertificate | CertificateProblem {
  let expires: number;
  try {
    expires = expiryOf(file, password);
  } catch (error) {
    return problemIn(error);
  }
  if (Number.isNaN(expires)) return "unreadable";
  if (expires <= Date.now()) return "expired";
  return { file: file.toString("base64"), password, expires };
}
