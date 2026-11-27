export const ACTIVITY_PREVIEW_MAX_WORDS = 7;

const INTENT_PATTERN = /"intent"\s*:\s*"((?:[^"\\]|\\.)*)"/;

export function activityPreview(text: string, maxWords = ACTIVITY_PREVIEW_MAX_WORDS): string {
  const words = text
    .slice(0, 600)
    .replace(/[*_`#>~[\]]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (words.length <= maxWords) return words.join(" ");
  return `${words.slice(0, maxWords - 1).join(" ")}…`;
}

function shortenLabel(text: string, maxWords = ACTIVITY_PREVIEW_MAX_WORDS): string {
  const words = text.split(/\s+/).filter(Boolean);
  return words.length <= maxWords ? words.join(" ") : `${words.slice(0, maxWords - 1).join(" ")}…`;
}

export function toolIntentLabel(toolArguments: string, toolName = ""): string {
  const match = INTENT_PATTERN.exec(toolArguments);
  if (match) {
    try {
      const intent = JSON.parse(`"${match[1]}"`);
      if (typeof intent === "string" && intent.trim()) return activityPreview(intent);
    } catch {
      return "";
    }
  }
  let args: unknown;
  try {
    args = JSON.parse(toolArguments);
  } catch {
    return "";
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) return "";
  const field = (key: string) => {
    const value = (args as Record<string, unknown>)[key];
    return typeof value === "string" ? value.trim() : "";
  };
  const described = field("toolSummary") || field("description") || field("action_summary");
  if (described) return activityPreview(described);
  if (!toolName) return "";
  const file = field("file_path") || field("notebook_path");
  if (file) {
    const name = toolName.toLowerCase();
    const verb = name === "read" ? "Read" : name === "write" ? "Write" : name.includes("edit") ? "Edit" : humanizeToolName(toolName);
    return shortenLabel(`${verb} ${file.split(/[\\/]/).pop() ?? file}`);
  }
  const target = field("query") || field("pattern") || field("url");
  return target ? shortenLabel(`${humanizeToolName(toolName)}: ${target}`) : "";
}

export function humanizeToolName(toolName: string): string {
  return toolName.split("_").map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}

export function formatActivityElapsed(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}
