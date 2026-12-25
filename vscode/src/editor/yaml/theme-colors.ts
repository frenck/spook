import { isScalar } from "yaml";

import {
  themeBodies,
  themeEntries,
} from "../configuration/dashboard-source/theme-declarations.ts";

function colorKey(name: string) {
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/i.test(name)) return false;
  return (
    /(?:^|-)(?:background|color(?:-light|-dark)?)$/.test(name) ||
    name.startsWith("ha-color-") ||
    /^codemirror-(?:atom|attribute|builtin|comment|def|keyword|meta|number|operator|property|qualifier|string|tag|type|variable)(?:-?\d+)?$/.test(
      name,
    )
  );
}

export function themeColorOffsets(root: unknown, area = "root"): Set<number> {
  const offsets = new Set<number>();
  function variables(node: unknown, modes = true) {
    for (const { name, value } of themeEntries(node)) {
      if (modes && name === "modes") {
        for (const { name: mode, value: body } of themeEntries(value))
          if (mode === "light" || mode === "dark") variables(body, false);
      } else if (
        colorKey(name) &&
        isScalar(value) &&
        !value.tag &&
        !value.anchor &&
        value.range
      )
        offsets.add(value.range[0]);
    }
  }

  for (const { value } of themeBodies(root, area)) variables(value);
  return offsets;
}
