"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { budgetTree, folderOptions, type Folder, type Envelope, type TreeRow } from "@/lib/budget-tree";
import { addEnvelope, addFolder, editEnvelope, editFolder, deleteEnvelope, deleteFolder } from "@/server/budget-operations";
import { alertStyle, deleteButton, fieldStyle, formStyle, primaryButton, secondaryButton } from "../form-styles";

type Selection = Pick<TreeRow, "kind" | "id">;
type EditingItem = TreeRow & { parentId: string | null };
type Props = { folders: Folder[]; envelopes: Envelope[] };
type Submit = (event: FormEvent<HTMLFormElement>) => void;
function FolderSelect({ id, folders, value, editingFolderId, disabled }: { id: string; folders: Folder[]; value: string | null; editingFolderId?: string; disabled?: boolean }) {
  return <label htmlFor={id} className="block text-sm font-medium text-slate-700">In folder
    <select id={id} name="folderId" defaultValue={value ?? ""} className={fieldStyle} disabled={disabled}>
      <option value="">Top level</option>
      {folderOptions(folders, editingFolderId).map((folder) => <option key={folder.id} value={folder.id}>{folder.path}</option>)}
    </select>
  </label>;
}

export function CategoryAddForm({ folders, error, pending, onSubmit }: { folders: Folder[]; error?: string; pending?: boolean; onSubmit?: Submit }) {
  return <form method="post" onSubmit={onSubmit} className={formStyle} aria-label="Add category or folder">
    <div className="grid items-end gap-4 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_auto]">
      <FolderSelect id="add-folder" folders={folders} value={null} disabled={pending} />
      <label htmlFor="add-name" className="block text-sm font-medium text-slate-700">Name<input id="add-name" name="name" className={fieldStyle} disabled={pending} /></label>
      <div className="flex flex-wrap gap-2"><button type="submit" name="kind" value="envelope" className={primaryButton} disabled={pending}>Add category</button><button type="submit" name="kind" value="folder" className={secondaryButton} disabled={pending}>Add folder</button></div>
    </div>
    {error && <p role="alert" className={alertStyle}>{error}</p>}
  </form>;
}

export function CategoryEditForm({ item, folders, error, pending, onSubmit, onDelete, onCancel }: {
  item: TreeRow & { parentId: string | null }; folders: Folder[]; error?: string; pending?: boolean; onSubmit?: Submit; onDelete?: () => void; onCancel?: () => void;
}) {
  return <form method="post" onSubmit={onSubmit} className={formStyle} aria-label={`Edit ${item.kind === "folder" ? "folder" : "category"}`}>
    <div className="grid gap-4 sm:grid-cols-2">
      <label htmlFor="edit-name" className="block text-sm font-medium text-slate-700">Name<input id="edit-name" name="name" defaultValue={item.name} className={fieldStyle} disabled={pending} /></label>
      <FolderSelect id="edit-folder" folders={folders} value={item.parentId} editingFolderId={item.kind === "folder" ? item.id : undefined} disabled={pending} />
    </div>
    <div className="mt-4 flex flex-wrap gap-2"><button type="submit" className={primaryButton} disabled={pending}>Save</button><button type="button" onClick={onDelete} className={deleteButton} disabled={pending}>Delete</button><button type="button" onClick={onCancel} className={secondaryButton} disabled={pending}>Cancel</button></div>
    {error && <p role="alert" className={alertStyle}>{error}</p>}
  </form>;
}

export function CategoriesView({ folders, envelopes, editing, editingSnapshot, addError, editError, pending, addKey = 0, onAdd, onSave, onEdit, onDelete, onCancel }: Props & {
  editing?: Selection | null; editingSnapshot?: EditingItem | null; addError?: string; editError?: string; pending?: boolean; addKey?: number;
  onAdd?: Submit; onSave?: Submit; onEdit?: (item: Selection) => void; onDelete?: () => void; onCancel?: () => void;
}) {
  const rows = budgetTree(folders, envelopes);
  if (editingSnapshot && editing?.id === editingSnapshot.id && editing.kind === editingSnapshot.kind && !rows.some((row) => row.id === editingSnapshot.id && row.kind === editingSnapshot.kind)) rows.push(editingSnapshot);
  return <section>
    <p className="mb-6 max-w-3xl text-sm leading-6 text-slate-600">Categories are your envelopes. Folders only group them; nest them as deep as you like. Only categories take transactions.</p>
    <CategoryAddForm key={addKey} folders={folders} error={addError} pending={pending} onSubmit={onAdd} />
    <div className="mt-6 overflow-x-auto rounded-xl border border-slate-200 bg-white">
      {rows.length ? <table className="w-full text-left text-sm"><thead className="bg-slate-50 text-slate-500"><tr><th scope="col" className="px-5 py-3 font-medium">Category</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>{rows.map((row) => {
          const selected = editing?.id === row.id && editing.kind === row.kind;
          const parentId = row.kind === "folder" ? folders.find((folder) => folder.id === row.id)?.parentFolderId : envelopes.find((envelope) => envelope.id === row.id)?.folderId;
          const resolvedParentId = parentId === undefined ? editingSnapshot?.parentId ?? null : parentId;
          return <tr key={`${row.kind}:${row.id}`} data-depth={row.depth} className="border-t border-slate-100">
            {selected ? <td colSpan={2} className="p-3"><CategoryEditForm key={`${row.kind}:${row.id}`} item={{ ...row, parentId: resolvedParentId }} folders={folders} error={editError} pending={pending} onSubmit={onSave} onDelete={onDelete} onCancel={onCancel} /></td> : <>
              <td className="px-5 py-4"><span style={{ paddingInlineStart: row.depth * 24 }}>{row.kind === "folder" ? "▾ " : ""}{row.name}</span></td>
              <td className="px-5 py-3 text-right"><button type="button" className="font-medium text-indigo-700 hover:text-indigo-900 disabled:opacity-60" disabled={pending} onClick={() => onEdit?.({ kind: row.kind, id: row.id })}>Edit</button></td>
            </>}
          </tr>;
        })}</tbody></table> : <p className="px-5 py-8 text-sm text-slate-500">No categories yet. Add a folder or a category above.</p>}
    </div>
    <p className="mt-4 max-w-4xl text-xs leading-5 text-slate-500">Add a category or a folder with the same name and folder fields; choose Top level for the root. Edit renames, moves or deletes. A folder must be empty to delete, and a category used in a card&apos;s latest run, a mapping or a note can&apos;t be deleted.</p>
  </section>;
}

export function Categories(props: Props) {
  const router = useRouter();
  const [editing, setEditing] = useState<Selection | null>(null);
  const [editingSnapshot, setEditingSnapshot] = useState<EditingItem | null>(null);
  const [addError, setAddError] = useState<string>();
  const [editError, setEditError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [addKey, setAddKey] = useState(0);
  async function run(operation: () => ReturnType<typeof addFolder>, editingForm: boolean) {
    if (pending) return;
    const error = editingForm ? setEditError : setAddError;
    setPending(true); error(undefined);
    try {
      const result = await operation();
      if (result && "ok" in result) {
        if (editingForm) { setEditing(null); setEditingSnapshot(null); } else setAddKey((key) => key + 1);
        router.refresh();
      } else {
        error(result && "error" in result ? result.error : "Refresh the page and try again.");
        if (!result) router.refresh();
      }
    } catch { error("We couldn't save this change. Try again."); }
    finally { setPending(false); }
  }
  function submit(event: FormEvent<HTMLFormElement>, editingForm: boolean) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = String(data.get("name") ?? ""); const parent = String(data.get("folderId") ?? "") || null;
    if (editingForm && editing) {
      const selected = editing;
      void run(() => selected.kind === "folder" ? editFolder(selected.id, { name, parentFolderId: parent }) : editEnvelope(selected.id, { name, folderId: parent }), true);
    } else if (!editingForm) {
      const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
      void run(() => submitter?.value === "folder" ? addFolder({ name, parentFolderId: parent }) : addEnvelope({ name, folderId: parent }), false);
    }
  }
  return <CategoriesView {...props} editing={editing} editingSnapshot={editingSnapshot} addError={addError} editError={editError} pending={pending} addKey={addKey}
    onAdd={(event) => submit(event, false)} onSave={(event) => submit(event, true)}
    onEdit={(item) => {
      const row = budgetTree(props.folders, props.envelopes).find((entry) => entry.id === item.id && entry.kind === item.kind)!;
      const parentId = item.kind === "folder" ? props.folders.find((entry) => entry.id === item.id)!.parentFolderId : props.envelopes.find((entry) => entry.id === item.id)!.folderId;
      setEditingSnapshot({ ...row, parentId }); setEditing(item); setEditError(undefined);
    }} onCancel={() => { setEditing(null); setEditingSnapshot(null); setEditError(undefined); }}
    onDelete={() => { if (editing) { const selected = editing; void run(() => selected.kind === "folder" ? deleteFolder(selected.id) : deleteEnvelope(selected.id), true); } }} />;
}
