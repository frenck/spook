import { copyFile } from "node:fs/promises";

await copyFile(
  "../custom_components/spook/ectoplasms/spook/editor_contract.json",
  "dist/contract.json",
);
await copyFile("../LICENSE.md", "dist/LICENSE.md");
