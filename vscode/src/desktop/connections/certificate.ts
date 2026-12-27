import { homedir } from "node:os";

import { type QuickPickItem, Uri, window, workspace } from "vscode";

import type { Address } from "../../connection/home.ts";
import { dateTimeText, t } from "../../i18n.ts";
import { type CertificateProblem, readCertificate } from "../certificate.ts";
import type { Homes } from "../homes.ts";
import { type ClientCertificate, passAt } from "../pass.ts";

// Such a file is a few thousand bytes, also with everyone who signed for it.
const largest = 100_000;

function problemText(problem: CertificateProblem) {
  switch (problem) {
    case "expired":
      return t("This client certificate has expired. Choose another one.");
    case "no_key":
      return t(
        "This file has a certificate without its key. Export it again, with the private key.",
      );
    default:
      return t(
        "Spook cannot read this file. Choose a client certificate that ends in .p12 or .pfx.",
      );
  }
}

async function chooseFile() {
  const [file] =
    (await window.showOpenDialog({
      title: t("Choose a Client Certificate"),
      openLabel: t("Choose"),
      filters: { [t("Client Certificate")]: ["p12", "pfx"] },
      // The one of this computer, also when the window shows another one.
      defaultUri: Uri.file(homedir()),
    })) ?? [];
  if (!file) return;
  try {
    const { size } = await workspace.fs.stat(file);
    if (size <= largest) return Buffer.from(await workspace.fs.readFile(file));
  } catch {
    // The error can name the file, and that is of no use to anyone.
  }
  void window.showErrorMessage(problemText("unreadable"));
}

// Most of these files have a password, and one without does not ask for it.
async function openFile(
  file: Buffer,
): Promise<ClientCertificate | CertificateProblem | undefined> {
  let prompt = t("The password of this file");
  let found = readCertificate(file, "");
  while (found === "wrong_password") {
    const password = await window.showInputBox({
      title: t("Client Certificate"),
      prompt,
      password: true,
      ignoreFocusOut: true,
    });
    if (password === undefined) return;
    found = readCertificate(file, password);
    prompt = t("That password is not right. Try again.");
  }
  return found;
}

// What there is already can be replaced or removed. Says whether anything
// changed.
export async function askCertificate(
  homes: Pick<Homes, "changePass">,
  address: Address,
) {
  const { certificate: before } = passAt(address);
  if (before) {
    const remove: QuickPickItem = {
      label: "$(trash) " + t("Remove This Certificate"),
    };
    const choice = await window.showQuickPick(
      [{ label: "$(file) " + t("Choose Another Certificate…") }, remove],
      {
        title: t("Client Certificate for {0}", address),
        placeHolder: t("Valid until {0}", dateTimeText(before.expires)),
      },
    );
    if (!choice) return false;
    if (choice === remove) {
      await homes.changePass(address, ({ headers }) => ({ headers }));
      return true;
    }
  }

  const file = await chooseFile();
  const certificate = file && (await openFile(file));
  if (typeof certificate === "string")
    void window.showErrorMessage(problemText(certificate));
  if (!certificate || typeof certificate === "string") return false;

  await homes.changePass(address, (pass) => ({ ...pass, certificate }));
  return true;
}
