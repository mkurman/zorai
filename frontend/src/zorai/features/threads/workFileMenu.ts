import type { CodeToolbarMenuItem } from "@/zorai/features/code/CodeToolbarMenu";

export type WorkFileMenuActions = {
  open: () => void;
  openInCooperation?: (() => void) | null;
  reveal: (absolutePath: string) => void;
  openExternal: (absolutePath: string) => void;
  copy: (text: string) => void;
};

export function workFileMenuItems(absolutePath: string, relativePath: string, actions: WorkFileMenuActions): CodeToolbarMenuItem[] {
  const fileName = absolutePath.split(/[\\/]/).pop() ?? absolutePath;
  const items: CodeToolbarMenuItem[] = [
    { key: "open", label: "Open", onSelect: actions.open },
    ...(actions.openInCooperation ? [{ key: "cooperation", label: "Open in Cooperation", onSelect: actions.openInCooperation }] : []),
    { key: "reveal", label: "Open Containing Folder", onSelect: () => actions.reveal(absolutePath) },
    { key: "open-external", label: "Open With Default App", onSelect: () => actions.openExternal(absolutePath) },
    { key: "copy-path", label: "Copy Path", separatorBefore: true, onSelect: () => actions.copy(absolutePath) },
  ];
  if (relativePath && relativePath !== absolutePath) {
    items.push({ key: "copy-relative", label: "Copy Relative Path", onSelect: () => actions.copy(relativePath) });
  }
  items.push({ key: "copy-name", label: "Copy File Name", onSelect: () => actions.copy(fileName) });
  return items;
}
