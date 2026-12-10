/**
 * The icons of Spook's tools for AI agents, for the AI agents page.
 *
 * Each tool names its own icon, in Python: `icon = "mdi:backup-restore"`
 * next to its group. The panel carries only the icons it uses and fetches
 * none, so the build reads them from the tool modules: the Material Design
 * Icons go into the bundle with the rest, the `spook:` ones come from
 * `virtual:spook-agent-tool-icons`. A tool with a new icon shows it without
 * a change here.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Plugin } from "vite";

// From the folder of this file, not its URL: a test runs it in a page made
// up by happy-dom, where the URL is not a file.
const ECTOPLASMS = resolve(
  import.meta.dirname,
  "../../custom_components/spook/ectoplasms",
);

// The line a tool names its icon on, in the class of the tool itself. A
// Python test holds every tool to having one there.
const ICON_LINE = /^ {4}icon = "(mdi|spook):([a-z0-9-]+)"$/m;

export interface AgentToolIcons {
  /** The names of the Material Design Icons, like `backup-restore`. */
  mdi: string[];
  /** The names of the icons of Spook's own set, like `xray`. */
  spook: string[];
}

/** Every tool module of Spook: `ectoplasms/<package>/tools/<tool>.py`. */
export function toolModules(): string[] {
  return readdirSync(ECTOPLASMS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const tools = join(ECTOPLASMS, entry.name, "tools");
      try {
        return readdirSync(tools)
          .filter((file) => file.endsWith(".py") && file !== "__init__.py")
          .map((file) => join(tools, file));
      } catch {
        return [];
      }
    })
    .sort();
}

/** The icons the tools name, each set sorted, each name once. */
export function agentToolIcons(
  watch: (file: string) => void = () => {},
): AgentToolIcons {
  const icons = { mdi: new Set<string>(), spook: new Set<string>() };
  for (const file of toolModules()) {
    watch(file);
    const found = ICON_LINE.exec(readFileSync(file, "utf8"));
    if (found) {
      icons[found[1] as keyof AgentToolIcons].add(found[2]);
    }
  }
  return { mdi: [...icons.mdi].sort(), spook: [...icons.spook].sort() };
}

const ID = "virtual:spook-agent-tool-icons";

/**
 * `virtual:spook-agent-tool-icons`: `mdi`, the names of the Material Design
 * Icons the tools use, and `spook`, the path of each `spook:` icon they use
 * by its name. Each path comes from `virtual:spook-icon/<name>`, so an icon
 * the panel shows elsewhere too is in the bundle once.
 */
export function agentToolIconsPlugin(): Plugin {
  return {
    name: "spook-agent-tool-icons",
    resolveId(id) {
      return id === ID ? `\0${ID}` : undefined;
    },
    load(id) {
      if (id !== `\0${ID}`) {
        return undefined;
      }

      const { mdi, spook } = agentToolIcons((file) => this.addWatchFile(file));
      return [
        ...spook.map(
          (name, index) =>
            `import icon${index} from ${JSON.stringify(`virtual:spook-icon/${name}`)};`,
        ),
        `export const mdi = ${JSON.stringify(mdi)};`,
        `export const spook = {${spook
          .map((name, index) => `${JSON.stringify(name)}:icon${index}`)
          .join(",")}};`,
      ].join("\n");
    },
  };
}
