function globExpression(glob: string): RegExp {
  let source = "";
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === "*" && glob[index + 1] === "*") {
      if (glob[index + 2] === "/") {
        source += "(?:.*/)?";
        index += 2;
      } else {
        source += ".*";
        index += 1;
      }
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`${glob.includes("/") ? "^" : "(?:^|/)"}${source}(?:/|$)`);
}

function splitGlobs(patterns: string): string[] {
  return patterns.split(",").map((glob) => glob.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/$/, "")).filter(Boolean);
}

export function searchExcludeMatcher(patterns: string): ((relativePath: string) => boolean) | null {
  const expressions = splitGlobs(patterns).map(globExpression);
  if (expressions.length === 0) return null;
  return (relativePath) => expressions.some((expression) => expression.test(relativePath.replace(/\\/g, "/")));
}

export function addSearchExclude(patterns: string, path: string): string {
  const globs = splitGlobs(patterns);
  const next = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return next && !globs.includes(next) ? [...globs, next].join(", ") : globs.join(", ");
}

export function removeSearchExclude(patterns: string, path: string): string {
  const target = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return splitGlobs(patterns).filter((glob) => glob !== target).join(", ");
}

export function isSearchExcluded(patterns: string, path: string): boolean {
  return searchExcludeMatcher(patterns)?.(path) ?? false;
}

export function mergeSearchExcludes(...patterns: string[]): string {
  return patterns.map((value) => value.trim()).filter(Boolean).join(", ");
}
