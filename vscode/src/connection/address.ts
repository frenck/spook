import { t } from "../i18n.ts";
import { window } from "vscode";
import { homeURL, IngressAddressError, plainLAN } from "./home.ts";

function validateAddress(value: string, desktop: boolean) {
  try {
    homeURL(value);
    if (!desktop && plainLAN(new URL(value)))
      return t("Use HTTPS or a loopback address in the web editor.");
    return undefined;
  } catch (error) {
    if (error instanceof IngressAddressError) return error.message;
    return t(
      "Enter an HTTPS address or a local HTTP address without credentials, query or fragment.",
    );
  }
}

export function manualAddress(
  value = "",
  desktop = false,
  prompt = t("Home Assistant address"),
) {
  return window.showInputBox({
    title: t("Connect to Home Assistant"),
    prompt,
    value,
    placeHolder: "https://home.example.com",
    validateInput: (input) => validateAddress(input, desktop),
  });
}
