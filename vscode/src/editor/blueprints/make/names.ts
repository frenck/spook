import { locale, t } from "../../../i18n.ts";
import type { Candidate } from "./candidates.ts";
import type { Details } from "./inputs.ts";
import { kindName } from "./words.ts";

const fields: Record<string, () => string> = {
  after: () => t("Start time"),
  before: () => t("End time"),
  at: () => t("Time"),
  delay: () => t("Delay"),
  timeout: () => t("Timeout"),
  target_temp_high: () => t("Highest temperature"),
  target_temp_low: () => t("Lowest temperature"),
};

const limits: Record<string, (what?: string) => string> = {
  above: (what) => (what ? t("{0} (above)", what) : t("Above")),
  below: (what) => (what ? t("{0} (below)", what) : t("Below")),
  number: (what) => (what ? t("{0} (limit)", what) : t("Limit")),
};

// What an input is called in the language of the user. Home Assistant has the
// words for entities. In English the ID says the same, and without a
// translation there is only that.
export function translatedName(
  { kind, value, field, about }: Candidate,
  home?: Details,
): string | undefined {
  if (new Intl.Locale(locale).language === "en") return;

  if (kind === "entity") {
    const id = String(value);
    if (!id.includes(".")) return kindName(kind);
    const deviceClass = deviceClassName(id, home);
    return deviceClass && /^(?:binary_)?sensor\./.test(id)
      ? t("{0} (sensor)", deviceClass)
      : home?.entityKind(id.split(".")[0]);
  }
  if (kind === "threshold")
    return limits[field]?.(
      about.length === 1 ? deviceClassName(about[0], home) : undefined,
    );
  // The name of the setting, like the API key of a service.
  if (kind === "secret") return;
  return fields[field]?.() ?? kindName(kind);
}

function deviceClassName(entity: string, home?: Details) {
  const deviceClass = home?.deviceClass(entity);
  return deviceClass && home?.entityKind(entity.split(".")[0], deviceClass);
}
