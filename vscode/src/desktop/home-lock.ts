import { randomUUID } from "node:crypto";
import {
  mkdtemp,
  readdir,
  rename,
  rmdir,
  stat,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { errorCode } from "../protocol/values.ts";

// VS Code 1.100 cannot enumerate secrets or compare and swap. Publish a
// non-empty directory atomically so another extension host sees its owner
// even if this process exits during a keychain write.
const lock = join(tmpdir(), "spook-homes-" + (process.getuid?.() ?? "user"));

// The owner touches its marker, so the others can see that it is still there.
// This many looks without a sign of it, about ten seconds, and it is gone. That
// counts looks and no time, for a computer that slept.
const heartbeat = 1000;
const patience = 200;

const alreadyGone = (error: unknown) =>
  ["ENOENT", "ENOTEMPTY", "EEXIST"].includes(errorCode(error) ?? "");

async function release(directory: string, owner: string) {
  await unlink(join(directory, owner)).catch((error: unknown) => {
    // Another window took it for a lock that was left behind.
    if (errorCode(error) !== "ENOENT") throw error;
  });
  await rmdir(directory).catch((error: unknown) => {
    // Another waiter may already have replaced the empty directory.
    if (!alreadyGone(error)) throw error;
  });
}

function ended(owner: string) {
  const match = /^(\d+)-[a-f0-9-]+$/.exec(owner);
  if (!match) return false;
  try {
    process.kill(Number(match[1]), 0);
    return false;
  } catch (error) {
    return errorCode(error) === "ESRCH";
  }
}

// Another window has the lock. Lets go of it when that one is gone.
function lookout() {
  let last: string | undefined;
  let quiet = 0;
  return async () => {
    const [owner] = await readdir(lock);
    if (!owner) return rmdir(lock);

    const sign = owner + " " + (await stat(join(lock, owner))).mtimeMs;
    quiet = sign === last ? quiet + 1 : 0;
    last = sign;
    // Remove only the marker we checked, never a successor's.
    if (ended(owner) || quiet >= patience) await release(lock, owner);
  };
}

export async function withHomeLock<T>(change: () => Promise<T>) {
  const pending = await mkdtemp(lock + "-");
  const owner = process.pid + "-" + randomUUID();
  await writeFile(join(pending, owner), "");
  const recover = lookout();
  let directory = pending;
  let beat: NodeJS.Timeout | undefined;
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(pending, lock);
        directory = lock;
        break;
      } catch (error) {
        const code = errorCode(error) ?? "";
        if (
          attempt >= 300 ||
          !["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"].includes(code)
        )
          throw error;
        await recover().catch((error: unknown) => {
          if (!alreadyGone(error)) throw error;
        });
        await delay(50);
      }
    }
    beat = setInterval(() => {
      const now = new Date();
      // A miss is no problem: the others wait for many of these.
      utimes(join(lock, owner), now, now).catch(() => undefined);
    }, heartbeat);
    beat.unref();
    return await change();
  } finally {
    clearInterval(beat);
    await release(directory, owner);
  }
}
