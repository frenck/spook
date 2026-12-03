/** What `frontend/scripts/spook-icons.ts` hands the `spook:` set. */
declare module "virtual:spook-icons" {
  import type { IconChunk, IconListItem } from "./icon-loader";

  export const list: () => Promise<IconListItem[]>;
  export const chunks: IconChunk[];
}
