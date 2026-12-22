"use server";

import "server-only";
import * as operations from "./category-rules-db";
import type { Result, MappingInput, NoteInput } from "./category-rules-db";
import { getSettingsSession } from "./session";

export async function getMappings() {
  if (!await getSettingsSession()) return null;
  return operations.getMappings();
}

export async function getNotes() {
  if (!await getSettingsSession()) return null;
  return operations.getNotes();
}

export async function editMapping(id: string, input: MappingInput): Promise<Result> {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.editMapping(session.user.id, id, input);
}

export async function deleteMapping(id: string): Promise<Result> {
  if (!await getSettingsSession()) return null;
  return operations.deleteMapping(id);
}

export async function addNote(input: NoteInput): Promise<Result> {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.addNote(session.user.id, input);
}

export async function editNote(id: string, input: NoteInput): Promise<Result> {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.editNote(session.user.id, id, input);
}

export async function deleteNote(id: string): Promise<Result> {
  if (!await getSettingsSession()) return null;
  return operations.deleteNote(id);
}
