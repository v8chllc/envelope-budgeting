"use server";

import "server-only";
import * as operations from "./budget-operations-db";
import type { Result, FolderInput, EnvelopeInput, CardInput } from "./budget-operations-db";
import { getSettingsSession } from "./session";

export async function getBudgetTree() {
  if (!await getSettingsSession()) return null;
  return operations.getBudgetTree();
}

export async function getCards() {
  if (!await getSettingsSession()) return null;
  return operations.getCards();
}

export async function addFolder(input: FolderInput): Promise<Result> {
  if (!await getSettingsSession()) return null;
  return operations.addFolder(input);
}

export async function editFolder(id: string, input: FolderInput): Promise<Result> {
  if (!await getSettingsSession()) return null;
  return operations.editFolder(id, input);
}

export async function deleteFolder(id: string): Promise<Result> {
  if (!await getSettingsSession()) return null;
  return operations.deleteFolder(id);
}

export async function addEnvelope(input: EnvelopeInput): Promise<Result> {
  if (!await getSettingsSession()) return null;
  return operations.addEnvelope(input);
}

export async function editEnvelope(id: string, input: EnvelopeInput): Promise<Result> {
  if (!await getSettingsSession()) return null;
  return operations.editEnvelope(id, input);
}

export async function deleteEnvelope(id: string): Promise<Result> {
  if (!await getSettingsSession()) return null;
  return operations.deleteEnvelope(id);
}

export async function addCard(input: CardInput): Promise<Result> {
  if (!await getSettingsSession()) return null;
  return operations.addCard(input);
}

export async function editCard(id: string, input: CardInput): Promise<Result> {
  if (!await getSettingsSession()) return null;
  return operations.editCard(id, input);
}

export async function deleteCard(id: string): Promise<Result> {
  if (!await getSettingsSession()) return null;
  return operations.deleteCard(id);
}
