import type { HomeFile } from "../configuration/workspace.ts";
import type { FolderConnection } from "./folder-connection.ts";
import {
  aboutThisFile,
  type FilePart,
  readAtOnce,
  readParts,
  readRest,
  Refused,
} from "./protocol.ts";

// One answer of the home: the first of these files, and the next ones that fit.
// No editor shows what comes from here, so it does not count as a version of
// the file that the person saw.
export function readTogether(
  connection: FolderConnection,
  paths: string[],
  limit: number,
  signal: AbortSignal,
) {
  const asked = paths.slice(0, readAtOnce).map((path) => ({ path }));
  return connection.ask(async (remote) => {
    const files: (HomeFile | Error)[] = [];
    for (const answer of await readParts(remote, asked)) {
      const refused = answer instanceof Refused;
      if (files.length && refused && !aboutThisFile(answer)) break;
      files.push(await whole(paths[files.length], answer));
    }
    return files;

    async function whole(path: string, answer: FilePart | Refused) {
      try {
        if (answer instanceof Refused) throw answer;
        const { marker, size } = answer;
        if (size > limit) throw new Refused("too_large");
        return { marker, bytes: await readRest(remote, path, answer, signal) };
      } catch (error) {
        if (aboutThisFile(error)) return error;
        throw error;
      }
    }
  });
}
