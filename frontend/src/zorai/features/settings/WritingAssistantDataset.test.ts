import { describe, expect, it } from "vitest";
import { datasetStatsText, formatBytes } from "./WritingAssistantDataset";

describe("writing assistant dataset", () => {
  it("shows how much has been saved so the user knows what Delete All and Export cover", () => {
    expect(datasetStatsText({ events: 1, bytes: 512, files: 1, directory: "/d" })).toBe("1 event, 512 B");
    expect(datasetStatsText({ events: 1200, bytes: 3.5 * 1024 * 1024, files: 2, directory: "/d" })).toBe("1200 events, 3.5 MB");
  });

  it("an empty dataset and stats still being counted read differently", () => {
    expect(datasetStatsText({ events: 0, bytes: 0, files: 0, directory: "/d" })).toBe("No events saved yet");
    expect(datasetStatsText(null)).toBe("Counting…");
  });

  it("sizes round sensibly across units", () => {
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(50 * 1024)).toBe("50 KB");
  });
});
