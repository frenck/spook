import { Uri } from "vscode";

import { referral } from "../../referral.ts";

function releaseNotes(code: string, key?: string | number) {
  switch (code) {
    case "top_level_renamed":
    case "trigger_platform":
      return "https://www.home-assistant.io/blog/2024/10/02/release-202410/";
    case "service_renamed":
      return "https://www.home-assistant.io/blog/2024/08/07/release-20248/";
    case "template_keys":
      // The release mentions these two keys, but not event_data_template.
      if (
        typeof key === "string" &&
        /^(["']?)(data|service)_template\1$/.test(key)
      )
        return "https://www.home-assistant.io/blog/2020/09/17/release-115/";
  }
}

export function syntaxCode(code: string, key?: string | number) {
  const notes = releaseNotes(code, key);
  return notes ? { value: code, target: Uri.parse(referral(notes)) } : code;
}
