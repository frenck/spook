import { t } from "../../i18n.ts";

const syntaxMessages: Record<string, string> = {
  DUPLICATE_KEY: "This YAML key appears more than once in the same mapping.",
  BAD_INDENT: "Check YAML indentation and closing brackets or braces.",
  TAB_AS_INDENT: "Use spaces instead of tabs for YAML indentation.",
  MISSING_CHAR: "Check for a missing colon, quote or closing delimiter.",
  BAD_DQ_ESCAPE: "Invalid escape in a double-quoted YAML string.",
  MULTIPLE_DOCS: "Use a single YAML document in this file.",
  UNEXPECTED_TOKEN: "Unexpected YAML token. Check the surrounding syntax.",
};

export function syntaxMessage(code: string, original?: string) {
  const hint = syntaxMessages[code];
  if (!hint) return original ?? t("Check the YAML syntax here.");
  const translated = t(hint);
  return original && translated === hint ? original : translated;
}
