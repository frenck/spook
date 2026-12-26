import type { Uri } from "vscode";

export function isSecretsFile(path: string) {
  return /(?:^|\/)secrets\.ya?ml$/i.test(path);
}

// Secrets, and what Home Assistant keeps for itself. Nothing in these files
// goes to an assistant or into a simulation.
export function isPrivateFile({ path }: Pick<Uri, "path">) {
  return isSecretsFile(path) || /(?:^|\/)\.storage\//i.test(path);
}
