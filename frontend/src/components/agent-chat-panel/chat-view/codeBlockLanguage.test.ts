import { describe, expect, it } from "vitest";
import { resolveFenceLanguage } from "./codeBlockLanguage";

const languages = [
  { id: "shell", aliases: ["Shell", "sh"], extensions: [".sh", ".bash"] },
  { id: "python", aliases: ["Python", "py"], extensions: [".py"] },
  { id: "typescript", aliases: ["TypeScript", "ts"], extensions: [".ts", ".tsx"] },
  { id: "rust", aliases: ["Rust"], extensions: [".rs"] },
  { id: "cpp", aliases: ["C++", "Cpp"], extensions: [".cpp"] },
];

describe("code block language", () => {
  it("colors the fence names models actually write, not only Monaco's own ids", () => {
    expect(resolveFenceLanguage("bash", languages)).toBe("shell");
    expect(resolveFenceLanguage("sh", languages)).toBe("shell");
    expect(resolveFenceLanguage("zsh", languages)).toBe("shell");
    expect(resolveFenceLanguage("py", languages)).toBe("python");
    expect(resolveFenceLanguage("TS", languages)).toBe("typescript");
    expect(resolveFenceLanguage("rs", languages)).toBe("rust");
    expect(resolveFenceLanguage("c++", languages)).toBe("cpp");
  });

  it("leaves unknown or missing fences as plain text instead of guessing a language", () => {
    expect(resolveFenceLanguage("", languages)).toBeNull();
    expect(resolveFenceLanguage("klingon", languages)).toBeNull();
  });
});
