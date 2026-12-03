import { getBridge } from "@/lib/bridge";

type Snapshot = ZoraiWritingAssistantSnapshot;
type InstallState = ZoraiLanguageToolInstallState;

const ACTIVE_PHASES = new Set<InstallState["phase"]>(["checking-java", "downloading", "extracting", "starting"]);
const DOCKER_COMMAND = "docker run -d -p 8081:8010 erikvl87/languagetool";

export function isInstallActive(install: InstallState | undefined): boolean {
  return Boolean(install && ACTIVE_PHASES.has(install.phase));
}

export function megabytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

export function installPhaseText(install: InstallState): string {
  switch (install.phase) {
    case "checking-java": return "Checking for Java…";
    case "downloading": return install.total ? `Downloading… ${megabytes(install.received)} of ${megabytes(install.total)}` : `Downloading… ${megabytes(install.received)}`;
    case "extracting": return "Unpacking…";
    case "starting": return "Starting LanguageTool…";
    default: return install.message;
  }
}

export function showLanguageToolSetup(snapshot: Snapshot): boolean {
  const install = snapshot.status.languageToolInstall;
  return !snapshot.status.languageTool.reachable || (install?.phase ?? "idle") !== "idle";
}

export function LanguageToolSetup({ snapshot, onSnapshot }: { snapshot: Snapshot; onSnapshot: (snapshot: Snapshot) => void }) {
  const bridge = getBridge();
  const install = snapshot.status.languageToolInstall ?? { phase: "idle", received: 0, total: 0, message: "" };
  const { settings } = snapshot;
  const reachable = snapshot.status.languageTool.reachable;
  const active = isInstallActive(install);
  const percent = install.total ? Math.min(100, Math.round((install.received / install.total) * 100)) : 0;
  const start = () => void bridge?.writingAssistantInstallLanguageTool?.().then(onSnapshot);

  return (
    <div className="zorai-setting-row">
      <div>
        <strong>{reachable ? "LanguageTool" : "LanguageTool isn't running"}</strong>
        <span>{reachable ? "Spelling and grammar are checked on this computer." : "About 250 MB download from languagetool.org. Runs on this computer, so your text stays private. Needs Java 17+."}</span>
      </div>
      <div className="zorai-loading-progress zorai-lt-setup">
        {active ? (
          <>
            <div className="zorai-loading-progress__label" role="status"><span>{installPhaseText(install)}</span>{install.phase === "downloading" && install.total ? <span>{percent}%</span> : null}</div>
            {install.phase === "downloading" ? (
              <div className="zorai-loading-progress__track"><div className="zorai-loading-progress__bar" style={{ width: `${install.total ? percent : 0}%` }} /></div>
            ) : null}
            <div className="zorai-setting-path">
              <button type="button" className="zorai-ghost-button zorai-ghost-button--compact" onClick={() => void bridge?.writingAssistantCancelLanguageToolInstall?.().then(onSnapshot)}>Cancel</button>
            </div>
          </>
        ) : (
          <>
            {install.message ? <p role={install.phase === "error" || install.phase === "needs-java" ? "alert" : "status"}>{install.message}</p> : null}
            {!reachable ? (
              <div className="zorai-setting-path">
                <button type="button" className="zorai-primary-button zorai-lt-setup__install" onClick={start}>{settings.serverJar ? "Reinstall LanguageTool" : "Install LanguageTool"}</button>
                {settings.serverJar ? (
                  <button type="button" className="zorai-ghost-button zorai-ghost-button--compact" disabled={!settings.enabled} onClick={() => void bridge?.writingAssistantUpdate?.({}).then(onSnapshot)}>Start LanguageTool</button>
                ) : null}
              </div>
            ) : null}
            {!reachable && settings.serverJar && !settings.enabled ? <span>Turn the Writing Assistant on to start LanguageTool.</span> : null}
          </>
        )}
        {!reachable ? (
          <details className="zorai-lt-setup__manual">
            <summary>Install it yourself</summary>
            <ol>
              <li>Download LanguageTool from <a href="https://languagetool.org/download/" target="_blank" rel="noreferrer">languagetool.org/download/</a> and unzip it.</li>
              <li>Paste the full path to <code>languagetool-server.jar</code> into Start LanguageTool Automatically above. Zorai starts it when the server address is on this computer (needs Java 17+).</li>
              <li>Or run it with Docker: <code>{DOCKER_COMMAND}</code> and leave the server address as http://127.0.0.1:8081.</li>
            </ol>
          </details>
        ) : null}
      </div>
    </div>
  );
}
