// Two concurrent stops must diverge at the branch index of the same
// parallel action. A later serial step would invalidate an earlier pause.
export function parallelSibling(path: string, other: string) {
  const branch = /\/parallel\/(\d+)\/sequence\//g;
  for (const match of path.matchAll(branch)) {
    const prefix = path.slice(0, match.index) + "/parallel/";
    if (!other.startsWith(prefix)) continue;
    const index = /^(\d+)\/sequence\//.exec(other.slice(prefix.length));
    if (index && index[1] !== match[1]) return true;
  }
  return false;
}
