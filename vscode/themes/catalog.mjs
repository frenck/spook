import { readFile } from "node:fs/promises";

import { parse } from "yaml";

// Home Assistant's built-in theme is supplied by its frontend. The variants
// in the integration only define the colors that differ from these defaults.
const home = {
  light: {
    "primary-background-color": "#fafafa",
    "card-background-color": "#ffffff",
    "secondary-background-color": "#e5e5e5",
    "primary-text-color": "#212121",
    "secondary-text-color": "#666666",
    "primary-color": "#009ac7",
    "codemirror-keyword": "#6262ff",
    "codemirror-number": "#ca7841",
    "codemirror-string": "#0077aa",
  },
  dark: {
    "primary-background-color": "#111111",
    "card-background-color": "#1c1c1c",
    "secondary-background-color": "#282828",
    "primary-text-color": "#e1e1e1",
    "secondary-text-color": "#9b9b9b",
    "primary-color": "#18bcf2",
    "codemirror-keyword": "#c792ea",
    "codemirror-property": "#c792ea",
    "codemirror-operator": "#89ddff",
    "codemirror-variable": "#f07178",
    "codemirror-atom": "#f78c6c",
    "codemirror-number": "#ff5370",
    "codemirror-def": "#82aaff",
    "codemirror-string": "#c3e88d",
    "codemirror-comment": "#9b9b9b",
  },
};

export async function palette(id, mode) {
  if (id === "home_assistant")
    return {
      "error-color": "#db4437",
      "warning-color": "#ffa600",
      "info-color": "#039be5",
      "success-color": "#43a047",
      ...home[mode],
    };
  const source = new URL(
    "../../custom_components/spook/themes/" + id + ".yaml",
    import.meta.url,
  );
  const [{ modes, extends: parent, ...shared }] = Object.values(
    parse(await readFile(source, "utf8")),
  );
  const base = id.startsWith("home_assistant_")
    ? "home_assistant"
    : parent === "Spook 👻"
      ? "spook"
      : undefined;
  if (parent && parent !== "Spook 👻")
    throw new Error("Unknown theme base in " + id);
  return {
    ...(base ? await palette(base, mode) : {}),
    ...shared,
    ...modes[mode],
  };
}
