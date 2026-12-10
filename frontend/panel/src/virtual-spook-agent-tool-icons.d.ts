/** What `frontend/scripts/agent-tool-icons.ts` hands the panel. */
declare module "virtual:spook-agent-tool-icons" {
  /** The Material Design Icons the tools name, like `backup-restore`. */
  export const mdi: string[];
  /** The path of each `spook:` icon the tools name, by its name. */
  export const spook: Record<string, string>;
}
