import yaml from "yaml";

import * as parse from "../src/editor/yaml/parse.ts";
import { fakeModule } from "./fake-vscode.ts";

// Every text that is parsed as YAML from here on, for a test about how often
// that happens. Import what is tested after calling this.
export function parsedYaml() {
  const parsed: string[] = [];
  function counted<Rest extends unknown[], Result>(
    read: (text: string, ...rest: Rest) => Result,
  ) {
    return (text: string, ...rest: Rest) => {
      parsed.push(text);
      return read(text, ...rest);
    };
  }

  fakeModule((name) => /(^|\/)parse\.ts$/.test(name), {
    ...parse,
    parseWith: counted(parse.parseWith),
    parseYaml: counted(parse.parseYaml),
    parseRaw: counted(parse.parseRaw),
  });
  fakeModule("yaml", { ...yaml, parseDocument: counted(yaml.parseDocument) });

  return parsed;
}
