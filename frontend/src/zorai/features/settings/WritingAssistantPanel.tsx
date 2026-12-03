import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { getBridge } from "@/lib/bridge";
import { useAgentStore, type AgentProviderId } from "@/lib/agentStore";
import { ModelSelector } from "@/components/settings-panel/shared";
import { LanguageToolSetup, showLanguageToolSetup } from "./LanguageToolSetup";
import { Panel, SettingRow } from "./settingsLayout";
import { WritingAssistantDataset } from "./WritingAssistantDataset";
import { useProviderIds } from "./settingsProviders";

type Snapshot = ZoraiWritingAssistantSnapshot;
type Settings = ZoraiWritingAssistantSettings;
type Appearance = ZoraiWritingAssistantAppearance;

const REWRITE_EFFORT_OPTIONS: Array<{ value: ZoraiWritingAssistantRewrite["effort"]; label: string }> = [
  { value: "", label: "Use the main model's level" },
  { value: "off", label: "Off (fastest)" },
  { value: "minimal", label: "Minimal" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "Extra high" },
  { value: "max", label: "Max" },
];

const LANGUAGETOOL_MISSING = "Spelling and grammar checks need LanguageTool. Install it in one click under Checking Engine below.";

export function linesToList(value: string): string[] {
  return value.split(/[\n,]/).map((line) => line.trim()).filter(Boolean);
}

export function writingAssistantStatusText(snapshot: Snapshot): string {
  const { settings, status } = snapshot;
  if (!settings.enabled) return "Off";
  if (status.serverError) return `Local API could not start on port ${settings.port}: ${status.serverError}`;
  if (settings.paused) return "Paused";
  if (!status.languageTool.reachable) return `Running. ${LANGUAGETOOL_MISSING}`;
  return `Checking — LanguageTool at ${status.languageTool.url}`;
}

export function shortcutStatusText(snapshot: Snapshot): string {
  const { settings, status } = snapshot;
  if (!settings.enabled) return "Turn the Writing Assistant on to use the shortcut.";
  const shortcut = status.shortcut;
  if (!shortcut) return "";
  if (shortcut.mode === "gnome") return `Works in every app — added to GNOME Settings → Keyboard → Custom Shortcuts as ${shortcut.binding}.`;
  if (shortcut.mode === "electron") return shortcut.error ?? `${shortcut.binding} is registered.`;
  return shortcut.error ? `Shortcut not active: ${shortcut.error}` : "No shortcut set.";
}

export function colorInputValue(color: string): string {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color);
  return short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase() : color.toLowerCase();
}

export function underlinePreviewStyle(appearance: Appearance, kind: "spelling" | "grammar"): CSSProperties {
  return {
    textDecorationLine: "underline",
    textDecorationStyle: appearance.underline,
    textDecorationColor: kind === "spelling" ? appearance.spellingColor : appearance.grammarColor,
    textDecorationThickness: `${appearance.thickness}px`,
    textUnderlineOffset: "3px",
  };
}

function Switch({ on, onToggle, label }: { on: boolean; onToggle: () => void; label: string }) {
  return (
    <button type="button" aria-label={label} className={["zorai-switch", on ? "zorai-switch--on" : ""].filter(Boolean).join(" ")} aria-pressed={on} onClick={onToggle}>
      <span />
    </button>
  );
}

function CommitInput({ value, onCommit, placeholder, multiline = false }: { value: string; onCommit: (value: string) => void; placeholder?: string; multiline?: boolean }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (draft !== value) onCommit(draft);
  };
  return multiline ? (
    <textarea className="zorai-input" rows={4} value={draft} placeholder={placeholder} spellCheck={false} onChange={(event) => setDraft(event.target.value)} onBlur={commit} />
  ) : (
    <input className="zorai-input" value={draft} placeholder={placeholder} spellCheck={false} onChange={(event) => setDraft(event.target.value)} onBlur={commit} onKeyDown={(event) => { if (event.key === "Enter") commit(); }} />
  );
}

function RewriteModelRows({ rewrite, onChange }: { rewrite: ZoraiWritingAssistantRewrite; onChange: (rewrite: ZoraiWritingAssistantRewrite) => void }) {
  const agentSettings = useAgentStore((state) => state.agentSettings);
  const providerIds = useProviderIds(agentSettings);
  return (
    <>
      <SettingRow label="Rewrite Provider" description="Provider used for rewrites, or your main Zorai model.">
        <select className="zorai-input" value={rewrite.provider} onChange={(event) => onChange({ ...rewrite, provider: event.target.value, model: "" })}>
          <option value="">(use main Zorai model)</option>
          {providerIds.map((id) => <option key={id} value={id}>{id}</option>)}
        </select>
      </SettingRow>
      <SettingRow label="Rewrite Model" description="A fast model keeps rewrites quick.">
        {rewrite.provider ? (
          <ModelSelector providerId={rewrite.provider as AgentProviderId} value={rewrite.model} customName={rewrite.model} onChange={(model) => onChange({ ...rewrite, model })} />
        ) : <span className="zorai-empty-state">(use main Zorai model)</span>}
      </SettingRow>
      <SettingRow label="Rewrite Reasoning" description="Thinking makes rewrites slower; off or low is usually enough.">
        <select className="zorai-input" value={rewrite.effort} onChange={(event) => onChange({ ...rewrite, effort: event.target.value as ZoraiWritingAssistantRewrite["effort"] })}>
          {REWRITE_EFFORT_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </SettingRow>
    </>
  );
}

export function WritingAssistantPanel() {
  const bridge = getBridge();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showToken, setShowToken] = useState(false);

  useEffect(() => {
    let active = true;
    void bridge?.writingAssistantGet?.().then((next) => { if (active) setSnapshot(next); });
    const unsubscribe = bridge?.onWritingAssistantChanged?.((next) => setSnapshot(next));
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [bridge]);

  if (!bridge?.writingAssistantGet) {
    return <Panel section="Writing Assistant" title="Unavailable"><p>The writing assistant needs the Zorai desktop app.</p></Panel>;
  }
  if (!snapshot) return null;

  const { settings } = snapshot;
  const update = (patch: Partial<Settings>) => void bridge.writingAssistantUpdate?.(patch).then(setSnapshot);
  const copy = (text: string, what: string) => void navigator.clipboard?.writeText(text).then(() => setNotice(`${what} copied`), () => setNotice(`Could not copy the ${what.toLowerCase()}`));
  const row = (label: string, description: string, control: ReactNode) => <SettingRow label={label} description={description}>{control}</SettingRow>;
  const appearance = settings.appearance;
  const updateAppearance = (patch: Partial<Appearance>) => update({ appearance: { ...appearance, ...patch } });

  return (
    <>
      <Panel section="Writing Assistant" title="Status">
        {row("Writing Assistant", "Spelling, grammar and style suggestions while you type, plus AI rewrites. While on, the top-bar icon gets writing tools and Zorai keeps running there when you close the window.", (
          <Switch label="Writing Assistant" on={settings.enabled} onToggle={() => update({ enabled: !settings.enabled })} />
        ))}
        {row("Pause Checking", "Stop checking everywhere without turning the assistant off. Also available from the top-bar icon.", (
          <Switch label="Pause checking" on={settings.paused} onToggle={() => update({ paused: !settings.paused })} />
        ))}
        {row("Status", "Whether text is currently being checked.", <span>{writingAssistantStatusText(snapshot)}</span>)}
      </Panel>

      <Panel section="Writing Assistant" title="Checking Engine">
        {row("LanguageTool Server", "Spelling and grammar run on a LanguageTool server. Use one on this computer to keep your text private. Remote servers receive everything you type in checked fields.", (
          <CommitInput value={settings.languageToolUrl} placeholder="http://127.0.0.1:8081" onCommit={(languageToolUrl) => update({ languageToolUrl })} />
        ))}
        {row("Start LanguageTool Automatically", "Path to languagetool-server.jar from the LanguageTool download. When set and the server address above is on this computer, Zorai starts it for you (needs Java).", (
          <CommitInput value={settings.serverJar} placeholder="~/LanguageTool-6.6/languagetool-server.jar" onCommit={(serverJar) => update({ serverJar })} />
        ))}
        {showLanguageToolSetup(snapshot) ? <LanguageToolSetup snapshot={snapshot} onSnapshot={setSnapshot} /> : null}
        {row("AI Rewrites", "Offer Improve, Shorten, Formal, Friendly and Fix rewrites using your main Zorai model or the one chosen below. Text is only sent to the model when you click one of them.", (
          <Switch label="AI rewrites" on={settings.aiRewrites} onToggle={() => update({ aiRewrites: !settings.aiRewrites })} />
        ))}
        {settings.aiRewrites ? <RewriteModelRows rewrite={settings.rewrite} onChange={(rewrite) => update({ rewrite })} /> : null}
      </Panel>

      <Panel section="Writing Assistant" title="Underlines">
        {row("Colours", "Spelling mistakes and grammar or style issues.", (
          <div className="zorai-setting-path">
            <input type="color" className="zorai-color-swatch" aria-label="Spelling colour" value={colorInputValue(appearance.spellingColor)} onChange={(event) => updateAppearance({ spellingColor: event.target.value })} />
            <input type="color" className="zorai-color-swatch" aria-label="Grammar colour" value={colorInputValue(appearance.grammarColor)} onChange={(event) => updateAppearance({ grammarColor: event.target.value })} />
          </div>
        ))}
        {row("Style", "How issues are underlined.", (
          <div className="zorai-setting-path">
            <select className="zorai-input" aria-label="Underline style" value={appearance.underline} onChange={(event) => updateAppearance({ underline: event.target.value as Appearance["underline"] })}>
              <option value="wavy">Wavy</option>
              <option value="solid">Solid</option>
              <option value="dotted">Dotted</option>
              <option value="dashed">Dashed</option>
            </select>
            <select className="zorai-input" aria-label="Underline thickness" value={appearance.thickness} onChange={(event) => updateAppearance({ thickness: Number(event.target.value) as Appearance["thickness"] })}>
              <option value={1}>Thin</option>
              <option value={2}>Medium</option>
              <option value={3}>Thick</option>
            </select>
          </div>
        ))}
        {row("Preview", "How underlines look in checked fields.", (
          <span>This <span style={underlinePreviewStyle(appearance, "spelling")}>sentance</span> <span style={underlinePreviewStyle(appearance, "grammar")}>have</span> two issues.</span>
        ))}
      </Panel>

      <Panel section="Writing Assistant" title="Where It Works">
        {row("In Zorai", "Underline issues in Zorai's own text fields, like the composer. Code editors and terminals are never checked.", (
          <Switch label="Check in Zorai" on={settings.inZorai} onToggle={() => update({ inZorai: !settings.inZorai })} />
        ))}
        {row("Websites", "Block list: check every site except the listed ones. Allow list: check only the listed sites. Password and payment fields are never checked.", (
          <select className="zorai-input" value={settings.siteMode} onChange={(event) => update({ siteMode: event.target.value as Settings["siteMode"] })}>
            <option value="blocklist">Check all sites except…</option>
            <option value="allowlist">Check only these sites…</option>
          </select>
        ))}
        {row(settings.siteMode === "allowlist" ? "Allowed Sites" : "Blocked Sites", "One site per line, e.g. mail.google.com. Subdomains are included.", (
          <CommitInput multiline value={settings.sites.join("\n")} placeholder="bank.example" onCommit={(value) => update({ sites: linesToList(value) })} />
        ))}
        {row("Personal Dictionary", "Words that are never flagged. One per line.", (
          <CommitInput multiline value={settings.dictionary.join("\n")} onCommit={(value) => update({ dictionary: linesToList(value) })} />
        ))}
      </Panel>

      <WritingAssistantDataset snapshot={snapshot} toggle={<Switch label="Save a local dataset" on={settings.dataset.enabled} onToggle={() => update({ dataset: { enabled: !settings.dataset.enabled } })} />} />

      <Panel section="Writing Assistant" title="Chrome Extension">
        {row("Pairing", "Load the extension from the browser-extension folder (chrome://extensions → Developer mode → Load unpacked), then paste this port and token into its options page.", (
          <div className="zorai-setting-path">
            <input className="zorai-input" readOnly value={`Port ${settings.port}`} aria-label="Port" />
            <input className="zorai-input" readOnly type={showToken ? "text" : "password"} value={snapshot.token} aria-label="Pairing token" />
            <button type="button" className="zorai-ghost-button" onClick={() => setShowToken((value) => !value)}>{showToken ? "Hide" : "Show"}</button>
            <button type="button" className="zorai-ghost-button" onClick={() => copy(snapshot.token, "Token")}>Copy Token</button>
            <button type="button" className="zorai-ghost-button" onClick={() => { if (window.confirm("Create a new pairing token? Paired browsers stop working until you paste the new one.")) void bridge.writingAssistantRegenerateToken?.().then(setSnapshot); }}>New Token</button>
          </div>
        ))}
        {row("Port", "Local port the extension connects to. Only this computer can reach it, and only with the token.", (
          <CommitInput value={String(settings.port)} onCommit={(value) => update({ port: Number(value) })} />
        ))}
      </Panel>

      <Panel section="Writing Assistant" title="Other Apps">
        {row("Check Selected Text", "Select text in any app and press this shortcut, e.g. CommandOrControl+Alt+G. Zorai shows the issues and rewrites, then copies the corrected text for you to paste back.", (
          <div className="zorai-setting-path">
            <CommitInput value={settings.shortcut} placeholder="CommandOrControl+Alt+G" onCommit={(shortcut) => update({ shortcut })} />
            <button type="button" className="zorai-ghost-button" onClick={() => void bridge.writingAssistantCheckSelection?.()}>Try It</button>
          </div>
        ))}
        {row("Shortcut Status", "On GNOME, Zorai adds the shortcut to GNOME Settings → Keyboard → Custom Shortcuts so it works while other apps are focused, and removes it when you turn the assistant off.", (
          <span>{shortcutStatusText(snapshot)}</span>
        ))}
        {row("GNOME Shortcut", "Adds the shortcut again if it was removed from GNOME Settings. The shortcut runs the script below.", (
          <div className="zorai-setting-path">
            <button
              type="button"
              className="zorai-ghost-button"
              disabled={!settings.enabled}
              onClick={() => void bridge.writingAssistantInstallGnomeShortcut?.().then((result) => setNotice(result.error ? `Shortcut: ${result.error}` : `Shortcut ${result.binding} added`))}
            >
              Re-add Shortcut
            </button>
            <button type="button" className="zorai-ghost-button" onClick={() => copy(snapshot.scriptPath, "Script path")}>Copy Script Path</button>
          </div>
        ))}
        {notice ? <p role="status">{notice}</p> : null}
      </Panel>
    </>
  );
}
