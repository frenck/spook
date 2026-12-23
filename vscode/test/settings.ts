import manifest from "../package.json" with { type: "json" };

type Setting = { default?: unknown; scope: string; enum?: string[] };

// The settings page is split into chapters. Tests look up a setting by its ID.
export const settings: Record<string, Setting | undefined> = Object.assign(
  {},
  ...manifest.contributes.configuration.map(({ properties }) => properties),
);
