"use server";

import "server-only";
import * as operations from "./budget-operations-db";
import type { Result, FolderInput, EnvelopeInput, CardInput } from "./budget-operations-db";
import { getSettingsSession } from "./session";

export async function getBudgetTree() {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.getBudgetTree(session.user.id);
}

export async function getCards() {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.getCards(session.user.id);
}

export async function addFolder(input: FolderInput): Promise<Result> {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.addFolder(session.user.id, input);
}

export async function editFolder(id: string, input: FolderInput): Promise<Result> {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.editFolder(session.user.id, id, input);
}

export async function deleteFolder(id: string): Promise<Result> {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.deleteFolder(session.user.id, id);
}

export async function addEnvelope(input: EnvelopeInput): Promise<Result> {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.addEnvelope(session.user.id, input);
}

export async function editEnvelope(id: string, input: EnvelopeInput): Promise<Result> {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.editEnvelope(session.user.id, id, input);
}

export async function deleteEnvelope(id: string): Promise<Result> {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.deleteEnvelope(session.user.id, id);
}

export async function addCard(input: CardInput): Promise<Result> {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.addCard(session.user.id, input);
}

export async function editCard(id: string, input: CardInput): Promise<Result> {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.editCard(session.user.id, id, input);
}

export async function deleteCard(id: string): Promise<Result> {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.deleteCard(session.user.id, id);
}
