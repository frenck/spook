import { join } from "node:path";
import { fileURLToPath } from "node:url";

const folder = fileURLToPath(new URL("../../test-failures/", import.meta.url));

// Keep what was on screen when a check failed. The workflow uploads the folder.
export async function captureFailure(page, name) {
  if (!page) return;
  const path = join(folder, `${name}-${Date.now()}.png`);
  try {
    await page.screenshot({ path, timeout: 10000 });
    console.log("Saved what was on screen in", path);
  } catch (error) {
    // The check's own error matters more than a missing picture.
    console.log("Could not take a screenshot:", error.message);
  }
}
