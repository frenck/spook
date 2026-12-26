// What Spook says about itself in its package.json. VS Code passes that on
// without types.
type Manifest = {
  version: string;
  contributes: {
    languageModelTools: { name: string; toolReferenceName: string }[];
    chatSkills: { path: string }[];
    chatAgents: { path: string }[];
    chatInstructions: { path: string }[];
  };
};

export function manifestOf(context: {
  readonly extension: { readonly packageJSON: Manifest };
}) {
  return context.extension.packageJSON;
}
