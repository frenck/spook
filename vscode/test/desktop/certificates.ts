import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setDefaultCACertificates } from "node:tls";

export const password = "a password";
const days = 30;

// Made on the spot, so there is no key of anything in the repository. From here
// on, this process trusts the authority that signed for the server.
export function certificates() {
  const folder = mkdtempSync(join(tmpdir(), "spook-certificates-"));
  const run = (...options: string[]) =>
    execFileSync("openssl", options, { cwd: folder, stdio: "pipe" });
  const read = (name: string) => readFileSync(join(folder, name));
  const key = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256"];

  function sign(name: string) {
    run(
      ...["req", ...key, "-nodes", "-subj", "/CN=" + name],
      ...["-keyout", name + ".key", "-out", name + ".csr"],
    );
    run(
      ...["x509", "-req", "-in", name + ".csr", "-days", String(days)],
      ...["-CA", "authority.pem", "-CAkey", "authority.key"],
      ...["-CAcreateserial", "-extfile", "names", "-out", name + ".pem"],
    );
  }
  function pack(name: string, secret = password, ...options: string[]) {
    const strong = ["-keypbe", "AES-256-CBC", "-certpbe", "AES-256-CBC"];
    run(
      ...["pkcs12", "-export", ...strong, "-macalg", "sha256"],
      ...["-in", name + ".pem", "-out", "packed.p12"],
      ...["-passout", "pass:" + secret, ...options],
    );
    return read("packed.p12");
  }

  try {
    writeFileSync(
      join(folder, "names"),
      "subjectAltName=DNS:localhost,IP:127.0.0.1\n",
    );
    run(
      ...["req", "-x509", ...key, "-nodes", "-days", String(days)],
      ...["-subj", "/CN=authority", "-keyout", "authority.key"],
      ...["-out", "authority.pem"],
    );
    for (const name of ["server", "lee", "sam"]) sign(name);
    setDefaultCACertificates([read("authority.pem").toString()]);

    return {
      server: {
        cert: read("server.pem"),
        key: read("server.key"),
        ca: read("authority.pem"),
      },
      lee: pack("lee", password, "-inkey", "lee.key"),
      sam: pack("sam", password, "-inkey", "sam.key"),
      withoutPassword: pack("lee", "", "-inkey", "lee.key"),
      withoutKey: pack("lee", password, "-nokeys"),
      expires: Date.now() + days * 24 * 3600 * 1000,
    };
  } finally {
    rmSync(folder, { recursive: true });
  }
}
