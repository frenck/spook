/** What the rows of X-ray's list share with the tree around them. */
import type { ComputedRef, InjectionKey, Ref } from "vue";
import type { ListBranch } from "../../xray-list";

export interface ListContext {
  isOpen: (node: ListBranch) => boolean;
  /** The long rooms whose quiet devices were unfolded. */
  unfolded: Ref<Set<string>>;
  /** The key of the row that takes Tab. */
  focusable: ComputedRef<string | undefined>;
  setOpen: (key: string, open: boolean) => void;
  /** What Enter does, and selecting the row. */
  activate: (key: string) => void;
  focus: (key: string) => Promise<void>;
  /** Names in a row, in the language of the moment: "this and that". */
  list: (names: string[]) => string;
  format: (count: number) => string;
}

export const LIST: InjectionKey<ListContext> = Symbol("xray-list");
