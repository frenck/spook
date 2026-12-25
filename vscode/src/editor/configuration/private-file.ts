import type { Uri } from "vscode";

// Secrets, and what Home Assistant keeps for itself. Nothing in these files
// goes to an assistant or into a simulation.
export function isPrivateFile({ path }: Pick<Uri, "path">) {
  return /(?:^|\/)(?:secrets\.ya?ml$|\.storage\/)/i.test(path);
}
