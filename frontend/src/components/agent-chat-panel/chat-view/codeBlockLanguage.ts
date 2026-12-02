export type MonacoLanguageInfo = { id: string; aliases?: string[]; extensions?: string[] };

const FENCE_ALIASES: Record<string, string> = {
  bash: "shell",
  zsh: "shell",
  console: "shell",
  shellscript: "shell",
  "c++": "cpp",
  golang: "go",
  jsonc: "json",
};

export function resolveFenceLanguage(fence: string, languages: MonacoLanguageInfo[]): string | null {
  const wanted = fence.trim().toLowerCase();
  if (!wanted) return null;
  const known = new Set(languages.map((language) => language.id));
  const aliased = FENCE_ALIASES[wanted];
  if (aliased && known.has(aliased)) return aliased;
  if (known.has(wanted)) return wanted;
  const match = languages.find((language) =>
    language.aliases?.some((alias) => alias.toLowerCase() === wanted)
    || language.extensions?.some((extension) => extension.toLowerCase() === `.${wanted}`));
  return match?.id ?? null;
}
