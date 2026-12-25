import yaml from "yaml";

import { fakeModule } from "./fake-vscode.ts";

// Every text that is parsed as YAML from here on, for a test about how often
// that happens. Import what is tested after calling this.
export function parsedYaml() {
  const parsed: string[] = [];
  fakeModule("yaml", {
    ...yaml,
    parseDocument(text, options) {
      parsed.push(text);
      return yaml.parseDocument(text, options);
    },
  });

  return parsed;
}
