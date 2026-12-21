import {
  mkdtemp,
  readdir,
  rename,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";

// VS Code 1.100 cannot enumerate secrets or compare and swap. Publish a
// non-empty directory atomically so another extension host sees its owner
// even if this process exits during a keychain write.
const lock = join(tmpdir(), "spook-homes-" + (process.getuid?.() ?? "user"));

async function release(directory: string, owner: string) {
  await unlink(join(directory, owner));
  await rmdir(directory).catch((error) => {
    // Another waiter may already have replaced the empty directory.
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
  });
}

async function recover() {
  const [owner] = await readdir(lock);
  if (!owner) return rmdir(lock);
  const match = /^(\d+)-[a-f0-9-]+$/.exec(owner);
  if (!match) return;
  try {
    process.kill(Number(match[1]), 0);
  } catch (error) {
    // Remove only the marker we checked, never a successor's.
    if ((error as NodeJS.ErrnoException).code === "ESRCH")
      await release(lock, owner);
  }
}

export async function withHomeLock<T>(change: () => Promise<T>) {
  const pending = await mkdtemp(lock + "-");
  const owner = process.pid + "-" + randomUUID();
  await writeFile(join(pending, owner), "");
  let directory = pending;
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(pending, lock);
        directory = lock;
        break;
      } catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        if (
          attempt >= 300 ||
          !["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"].includes(code ?? "")
        )
          throw error;
        await recover().catch((error) => {
          if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code))
            throw error;
        });
        await delay(50);
      }
    }
    return await change();
  } finally {
    await release(directory, owner);
  }
}
