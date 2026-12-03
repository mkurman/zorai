import { useEffect, useState, type ReactNode } from "react";
import { getBridge } from "@/lib/bridge";
import { Panel, SettingRow } from "./settingsLayout";

type Stats = ZoraiWritingAssistantDatasetStats;

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

export function datasetStatsText(stats: Stats | null | undefined): string {
  if (!stats) return "Counting…";
  if (stats.events === 0) return "No events saved yet";
  return `${stats.events} event${stats.events === 1 ? "" : "s"}, ${formatBytes(stats.bytes)}`;
}

export function WritingAssistantDataset({ snapshot, toggle }: { snapshot: ZoraiWritingAssistantSnapshot; toggle: ReactNode }) {
  const bridge = getBridge();
  const [stats, setStats] = useState<Stats | null>(snapshot.status.dataset ?? null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (snapshot.status.dataset) setStats(snapshot.status.dataset);
  }, [snapshot.status.dataset]);

  useEffect(() => {
    let active = true;
    void bridge?.writingAssistantDatasetStats?.().then((next) => { if (active) setStats(next); }, () => {});
    return () => {
      active = false;
    };
  }, [bridge]);

  const openFolder = () => void bridge?.writingAssistantDatasetOpen?.().then((result) => setNotice(result.error ? `Could not open the folder: ${result.error}` : null));
  const exportAll = () => void bridge?.writingAssistantDatasetExport?.().then(
    (result) => { if (result) setNotice(`Exported to ${result.path}`); },
    (error: unknown) => setNotice(`Export failed: ${error instanceof Error ? error.message : String(error)}`),
  );
  const deleteAll = () => {
    if (!window.confirm("Delete every saved dataset event? This cannot be undone.")) return;
    void bridge?.writingAssistantDatasetDelete?.().then((next) => {
      setStats(next);
      setNotice("Dataset deleted");
    }, (error: unknown) => setNotice(`Delete failed: ${error instanceof Error ? error.message : String(error)}`));
  };

  return (
    <Panel section="Writing Assistant" title="Dataset">
      <SettingRow label="Save a local dataset" description="Keeps a private log of corrections and AI rewrites on this computer, for training or evaluating models. Includes the text you checked. Off by default.">
        {toggle}
      </SettingRow>
      <SettingRow label="Saved Events" description={stats?.directory ?? ""}>
        <div className="zorai-setting-path">
          <span>{datasetStatsText(stats)}</span>
          <button type="button" className="zorai-ghost-button" onClick={openFolder}>Open Folder</button>
          <button type="button" className="zorai-ghost-button" disabled={!stats?.events} onClick={exportAll}>Export…</button>
          <button type="button" className="zorai-ghost-button" disabled={!stats?.events} onClick={deleteAll}>Delete All</button>
        </div>
      </SettingRow>
      {notice ? <p role="status">{notice}</p> : null}
    </Panel>
  );
}
