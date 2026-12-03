/**
 * What `frontend/scripts/spook-icons.ts` hands the `spook:` set.
 *
 * Import types, not an `import`: an ambient module of a script cannot import
 * by a relative path, and `skipLibCheck` would hide that it then has none.
 */
declare module "virtual:spook-icons" {
  export const list: () => Promise<import("./icon-loader").IconListItem[]>;
  export const chunks: import("./icon-loader").IconChunk[];
}
