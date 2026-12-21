import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  agentReadImageFile: vi.fn(),
  agentReadAudioFile: vi.fn(),
  workspaceListDirectory: vi.fn(),
  fetchFilePreview: vi.fn(),
}));

vi.mock("@/lib/bridge", () => ({
  getBridge: () => ({ agentReadImageFile: mocks.agentReadImageFile, agentReadAudioFile: mocks.agentReadAudioFile, workspaceListDirectory: mocks.workspaceListDirectory }),
}));

vi.mock("@/lib/agentWorkContext", () => ({
  fetchFilePreview: mocks.fetchFilePreview,
  fetchGitDiff: vi.fn(),
}));

vi.mock("@/components/WorkspaceCodeEditor", () => ({ MonacoReadOnlyView: () => null }));

const settingsState = vi.hoisted(() => ({ settings: { allowInteractiveEmbeds: true } }));

vi.mock("@/lib/settingsStore", () => {
  const useSettingsStore = (selector: (state: typeof settingsState) => unknown) => selector(settingsState);
  useSettingsStore.getState = () => settingsState;
  useSettingsStore.subscribe = () => () => {};
  return { useSettingsStore };
});

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadFilePreviewSection, mediaKindForPath, mediaUrlForPath, PreviewSectionView, resolveMarkdownImageSrc } from "./ThreadFilePreviewOverlay";

describe("loadFilePreviewSection", () => {
  beforeEach(() => {
    mocks.agentReadImageFile.mockReset();
    mocks.agentReadAudioFile.mockReset();
    mocks.workspaceListDirectory.mockReset();
    mocks.fetchFilePreview.mockReset();
  });

  it("lists a folder's files and subfolders instead of calling it a binary file", async () => {
    mocks.fetchFilePreview.mockResolvedValue({ path: "~/Downloads/zorai-promo", content: "", truncated: false, isText: false });
    mocks.workspaceListDirectory.mockResolvedValue([
      { name: "frames", path: "frames", isDirectory: true, isSymbolicLink: false, sizeBytes: 0, modifiedAt: 1 },
      { name: "promo.mp4", path: "promo.mp4", isDirectory: false, isSymbolicLink: false, sizeBytes: 2048, modifiedAt: 1 },
    ]);

    const section = await loadFilePreviewSection("~/Downloads/zorai-promo");

    expect(mocks.workspaceListDirectory).toHaveBeenCalledWith("~/Downloads/zorai-promo", "");
    expect(section).toMatchObject({ kind: "directory", title: "Folder · 2 items" });
    expect(section?.text).not.toContain("Binary");
  });

  it("opens PDFs in the built-in viewer instead of calling them binary files", async () => {
    const section = await loadFilePreviewSection("/home/me/Downloads/tabelka temperatury.pdf");

    expect(section).toMatchObject({ kind: "pdf", text: "zorai-media://local/home/me/Downloads/tabelka%20temperatury.pdf" });
    expect(mocks.fetchFilePreview).not.toHaveBeenCalled();
  });

  it("keeps the binary-file notice for real binary files", async () => {
    mocks.fetchFilePreview.mockResolvedValue({ path: "/work/blob.bin", content: "", truncated: false, isText: false });
    mocks.workspaceListDirectory.mockRejectedValue(new Error("not a directory"));

    const section = await loadFilePreviewSection("/work/blob.bin");

    expect(section).toMatchObject({ kind: "file-preview", text: "Binary file preview is not available." });
  });

  it("says a missing file is missing instead of calling it binary, so a stale link in a reply is not mistaken for a broken file", async () => {
    mocks.fetchFilePreview.mockResolvedValue({ path: "/work/sft_mix_v3_1.json", content: "", truncated: false, isText: false });
    mocks.workspaceListDirectory.mockImplementation(async (path: string) => {
      if (path === "/work") return [{ name: "config.yaml" }];
      throw new Error("not a directory");
    });

    const section = await loadFilePreviewSection("/work/sft_mix_v3_1.json");

    expect(section).toMatchObject({ kind: "file-preview", title: "File not found" });
    expect(section?.text).toContain("does not exist");
  });

  it("plays generated speech and other audio files instead of showing the binary-file notice", async () => {
    mocks.agentReadAudioFile.mockResolvedValue("data:audio/mpeg;base64,bXAz");

    const section = await loadFilePreviewSection("/tmp/zorai-speech-04b1.mp3");

    expect(mocks.agentReadAudioFile).toHaveBeenCalledWith("/tmp/zorai-speech-04b1.mp3");
    expect(section).toMatchObject({ kind: "audio", text: "data:audio/mpeg;base64,bXAz" });
    expect(mocks.fetchFilePreview).not.toHaveBeenCalled();
  });

  it("renders image files as images instead of the binary-file notice", async () => {
    mocks.agentReadImageFile.mockResolvedValue("data:image/png;base64,cG5n");

    const section = await loadFilePreviewSection("/work/out/chart.PNG");

    expect(section).toEqual({
      title: "Image preview",
      kind: "image",
      text: "data:image/png;base64,cG5n",
      path: "/work/out/chart.PNG",
    });
    expect(mocks.fetchFilePreview).not.toHaveBeenCalled();
  });

  it("falls back to the daemon file preview when the image cannot be read", async () => {
    mocks.agentReadImageFile.mockResolvedValue(null);
    mocks.fetchFilePreview.mockResolvedValue({ path: "/work/logo.svg", content: "<svg/>", truncated: false, isText: true });

    const section = await loadFilePreviewSection("/work/logo.svg");

    expect(section?.kind).toBe("file-preview");
    expect(section?.text).toBe("<svg/>");
  });

  it("previews generated mp4 files as playable video through the app media scheme instead of the binary notice", async () => {
    const section = await loadFilePreviewSection("/root/threads/t1/artifacts/media/video 1.mp4");

    expect(section).toEqual({
      title: "Video preview",
      kind: "video",
      text: "zorai-media://local/root/threads/t1/artifacts/media/video%201.mp4",
      path: "/root/threads/t1/artifacts/media/video 1.mp4",
    });
    expect(mocks.fetchFilePreview).not.toHaveBeenCalled();
    expect(mocks.agentReadImageFile).not.toHaveBeenCalled();
  });

  it("does not try the image reader for text files", async () => {
    mocks.fetchFilePreview.mockResolvedValue({ path: "/work/a.ts", content: "x", truncated: false, isText: true });

    await loadFilePreviewSection("/work/a.ts");

    expect(mocks.agentReadImageFile).not.toHaveBeenCalled();
  });

  it("reads HTML past the 64 KiB text cap, since a truncated page loses its Preview/Code toggle", async () => {
    mocks.fetchFilePreview.mockResolvedValue({ path: "/work/report.html", content: "<html></html>", truncated: false, isText: true });

    await loadFilePreviewSection("/work/report.html");

    expect(mocks.fetchFilePreview).toHaveBeenCalledWith("/work/report.html", 512 * 1024);
  });
});

describe("media previews", () => {
  it("streams video through the app media scheme so it plays in dev and packaged builds", async () => {
    const section = await loadFilePreviewSection("~/Downloads/zorai-promo/this thread #1.mp4");
    expect(section).toMatchObject({ kind: "video", text: "zorai-media://local/~/Downloads/zorai-promo/this%20thread%20%231.mp4" });
    expect(mediaUrlForPath("/tmp/a?b.webm")).toBe("zorai-media://local/tmp/a%3Fb.webm");
  });

  it("loads markdown images relative to the previewed file, the way the document's author wrote them", () => {
    const doc = "/mnt/e/research/docs/blog.md";
    expect(resolveMarkdownImageSrc(doc, "figures/two lineages.png")).toBe("zorai-media://local/mnt/e/research/docs/figures/two%20lineages.png");
    expect(resolveMarkdownImageSrc(doc, "./a.svg")).toBe("zorai-media://local/mnt/e/research/docs/a.svg");
    expect(resolveMarkdownImageSrc(doc, "../assets/b%20c.png?raw=1")).toBe("zorai-media://local/mnt/e/research/assets/b%20c.png");
    expect(resolveMarkdownImageSrc(doc, "/tmp/abs.png")).toBe("zorai-media://local/tmp/abs.png");
    expect(resolveMarkdownImageSrc(doc, "https://example.com/x.png")).toBe("https://example.com/x.png");
    expect(resolveMarkdownImageSrc(doc, "data:image/png;base64,AAAA")).toBe("data:image/png;base64,AAAA");
  });

  it("recognises which files open in the image or media lightbox", () => {
    expect(mediaKindForPath("/x/shot.PNG")).toBe("image");
    expect(mediaKindForPath("/x/clip.mov")).toBe("video");
    expect(mediaKindForPath("/x/voice.flac")).toBe("audio");
    expect(mediaKindForPath("/x/notes.md")).toBeNull();
  });
});

describe("HTML file preview", () => {
  const page = { title: "File preview", kind: "file-preview" as const, text: "<h1>KV cache</h1>", path: "/home/u/docs/scaling.html" };
  const render = (section: Parameters<typeof PreviewSectionView>[0]["section"]) => renderToStaticMarkup(createElement(PreviewSectionView, { section }));

  it("shows an agent-made page rendered in a sandbox, with its source one click away", () => {
    const html = render(page);

    expect(html).toContain("<iframe");
    expect(html).toContain('sandbox="allow-scripts"');
    expect(html).toContain("Code");
  });

  it("falls back to source when the page is truncated or interactive embeds are turned off", () => {
    expect(render({ ...page, truncated: true, text: `${page.text}\n\n[Preview truncated]` })).not.toContain("<iframe");

    settingsState.settings.allowInteractiveEmbeds = false;
    try {
      expect(render(page)).not.toContain("<iframe");
    } finally {
      settingsState.settings.allowInteractiveEmbeds = true;
    }
  });
});

describe("git diff section", () => {
  const diff = { title: "Git diff", kind: "git-diff" as const, text: "+added", path: "/repo/a.md" };
  const render = (section: Parameters<typeof PreviewSectionView>[0]["section"]) => renderToStaticMarkup(createElement(PreviewSectionView, { section }));

  it("remembers that the operator collapsed the diff so the next file opens with the preview taking the space", () => {
    const store = new Map<string, string>([["zorai.filePreview.gitDiffCollapsed", "1"]]);
    vi.stubGlobal("window", { localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value) } });
    try {
      const html = render(diff);
      expect(html).toContain("is-collapsed");
      expect(html).toContain('aria-expanded="false"');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("opens expanded by default and only offers the toggle on the diff, not on the file preview", () => {
    const html = render(diff);
    expect(html).toContain('aria-expanded="true"');
    expect(html).not.toContain("is-collapsed");
    expect(render({ title: "File preview", kind: "file-preview", text: "hi", path: "/repo/a.txt" })).not.toContain("zorai-file-preview-overlay__collapse");
  });
});
