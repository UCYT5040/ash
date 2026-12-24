import type { RepoHandle } from "../../types";

const ROOT_README_PATTERN = /^readme(\.[a-z0-9]+)?$/i;

interface LoadedReadme {
  file: string;
  content: string;
  trimmedLength: number;
}

const cache = new WeakMap<RepoHandle, Promise<LoadedReadme | null>>();

export function loadReadme(repo: RepoHandle): Promise<LoadedReadme | null> {
  if (cache.has(repo)) return cache.get(repo)!;

  const pending = (async () => {
    const files = await repo.listFiles();
    const candidates = files.filter(
      (file) => !file.includes("/") && ROOT_README_PATTERN.test(file),
    );
    if (candidates.length === 0) return null;

    const file =
      candidates.find((file) => /^readme\.md$/i.test(file)) ?? candidates[0]!;
    const content = await repo.readFile(file);
    const trimmedLength = content.trim().length;

    return { file, content, trimmedLength };
  })();

  cache.set(repo, pending);
  return pending;
}
