import {
  phraseDeclarations,
  type VocabularyFile,
} from "./authoring/phrases.ts";
import {
  type ProjectFiles,
  projectPaths,
  resolvePath,
  sourceReader,
} from "./paths.ts";

type SentenceFiles = { files: VocabularyFile[]; limited: boolean };

const sentenceLimit = 128;

// Keep this index separate from includes. Assist loads one language tree at
// a time, and only a sentence reference needs to read its siblings.
export function sentenceIndex(
  files: ProjectFiles,
  area: (path: string) => string | undefined,
) {
  async function language(base: string) {
    const paths = projectPaths(files);
    const candidates: string[] = [];
    let remaining = 4_000_000;
    let limited = false;
    try {
      if ((await paths.entry(base))?.directory)
        await paths.expand(base, candidates);
    } catch {
      limited = true;
    }
    const siblings = candidates.filter((path) => area(path) === "sentences");
    const cache = new Map<string, Promise<VocabularyFile | undefined>>();
    async function read(path: string, readFile: ProjectFiles["read"]) {
      try {
        const text = await readFile(path);
        remaining -= text.length;
        if (text.length > 1_000_000 || remaining < 0) {
          limited = true;
          return;
        }
        return { path, declarations: phraseDeclarations(text) };
      } catch {
        limited = true;
      }
    }
    return async (current: string) => {
      const results: VocabularyFile[] = [];
      if (!siblings.includes(current)) return { files: results, limited: true };
      const unread = siblings.filter(
        (path) => path !== current && !cache.has(path),
      );
      const readFile = sourceReader(files, unread);
      let visited = 0;
      for (const path of siblings) {
        if (path === current) continue;
        if (++visited > sentenceLimit) break;
        if (!cache.has(path)) {
          if (remaining < 0) continue;
          cache.set(path, read(path, readFile));
        }
        const file = await cache.get(path);
        if (file) results.push(file);
      }
      return {
        files: results,
        limited: limited || paths.limited || visited > sentenceLimit,
      };
    };
  }
  const languages = new Map<string, ReturnType<typeof language>>();
  return async (path: string): Promise<SentenceFiles> => {
    const base = /^custom_sentences\/[a-zA-Z0-9_-]+(?=\/)/.exec(path)?.[0];
    if (!base || area(path) !== "sentences" || resolvePath("", path) !== path)
      return { files: [], limited: false };

    let lookup = languages.get(base);
    if (!lookup) {
      lookup = language(base);
      languages.set(base, lookup);
    }
    return (await lookup)(path);
  };
}
