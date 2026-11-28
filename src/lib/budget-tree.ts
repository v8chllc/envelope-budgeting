export type Folder = { id: string; name: string; parentFolderId: string | null };
export type Envelope = { id: string; name: string; folderId: string | null };
export type TreeRow = { kind: "folder" | "envelope"; id: string; name: string; depth: number };

export function compareNames(a: { name: string }, b: { name: string }): number {
  return a.name.toLowerCase().localeCompare(b.name.toLowerCase(), "en-US");
}

/** Walk upward rather than imposing a depth limit on a folder hierarchy. */
export function folderPath(id: string | null, folders: Folder[]): string[] {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const names: string[] = [];
  const visited = new Set<string>();
  while (id !== null) {
    const folder = byId.get(id);
    if (!folder || visited.has(id)) throw new Error("Invalid folder hierarchy");
    visited.add(id);
    names.push(folder.name);
    id = folder.parentFolderId;
  }
  return names.reverse();
}

export function envelopePath(envelope: Envelope, folders: Folder[]): string {
  return [...folderPath(envelope.folderId, folders), envelope.name].join(" › ");
}

export function isFolderWithin(id: string | null, ancestorId: string, folders: Folder[]): boolean {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const visited = new Set<string>();
  while (id !== null) {
    if (id === ancestorId) return true;
    if (visited.has(id)) throw new Error("Invalid folder hierarchy");
    visited.add(id);
    const folder = byId.get(id);
    if (!folder) return false;
    id = folder.parentFolderId;
  }
  return false;
}

export function budgetTree(folders: Folder[], envelopes: Envelope[]): TreeRow[] {
  const rows: TreeRow[] = [];
  const children = (parentId: string | null, depth: number): TreeRow[] => [
    ...folders.filter((folder) => folder.parentFolderId === parentId).sort(compareNames).map((folder) => ({ kind: "folder" as const, id: folder.id, name: folder.name, depth })),
    ...envelopes.filter((envelope) => envelope.folderId === parentId).sort(compareNames).map((envelope) => ({ kind: "envelope" as const, id: envelope.id, name: envelope.name, depth })),
  ];
  const stack = children(null, 0).reverse();
  while (stack.length) {
    const row = stack.pop()!;
    rows.push(row);
    if (row.kind === "folder") stack.push(...children(row.id, row.depth + 1).reverse());
  }
  return rows;
}

export function folderOptions(folders: Folder[], editingFolderId?: string): { id: string; path: string }[] {
  return budgetTree(folders, []).filter((row) => !editingFolderId || !isFolderWithin(row.id, editingFolderId, folders)).map((row) => ({ id: row.id, path: folderPath(row.id, folders).join(" › ") }));
}
