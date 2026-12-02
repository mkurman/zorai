import { useEffect, useState } from "react";
import { resolveFenceLanguage } from "./codeBlockLanguage";

async function colorizeCode(source: string, fence: string): Promise<string | null> {
  const [{ monaco }, { applyMonacoGuiTheme }] = await Promise.all([
    import("@/lib/monacoEnvironment"),
    import("@/lib/monacoGuiTheme"),
  ]);
  const language = resolveFenceLanguage(fence, monaco.languages.getLanguages());
  if (!language) return null;
  applyMonacoGuiTheme(monaco);
  return monaco.editor.colorize(source, language, { tabSize: 2 });
}

export function CodeBlock({ language, source }: { language: string; source: string }) {
  const [html, setHtml] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!language) {
      setHtml(null);
      return;
    }
    let cancelled = false;
    void colorizeCode(source, language).then(
      (colored) => { if (!cancelled) setHtml(colored); },
      () => { if (!cancelled) setHtml(null); },
    );
    return () => { cancelled = true; };
  }, [language, source]);

  const copy = () => {
    void navigator.clipboard?.writeText(source).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }, () => undefined);
  };

  return (
    <div className="acp-code-block">
      <button
        type="button"
        className="acp-code-block__copy"
        title={copied ? "Copied" : "Copy code"}
        aria-label={copied ? "Copied" : "Copy code"}
        onClick={copy}
      >
        {copied ? (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="20 6 9 17 4 12" />
          </svg>
        ) : (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="9" y="9" width="13" height="13" rx="2" />
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
          </svg>
        )}
      </button>
      <pre>
        {html !== null
          ? <code className="acp-code-block__colored" dangerouslySetInnerHTML={{ __html: html }} />
          : <code>{source}</code>}
      </pre>
    </div>
  );
}
