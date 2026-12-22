"use server";

import "server-only";
import { getSettingsSession } from "./session";
import * as db from "./ledger-operations-db";
import type { AccountInput, CardDefaults, TagInput } from "./ledger-operations-db";

export async function getAccounts() {
  const session = await getSettingsSession();
  return session ? db.getAccounts(session.user.id) : null;
}
export async function getTags() {
  const session = await getSettingsSession();
  return session ? db.getTags(session.user.id) : null;
}
export async function getCategoryTags() {
  const session = await getSettingsSession();
  return session ? db.getCategoryTags(session.user.id) : null;
}
export async function getCardDefaults(id: string) {
  const session = await getSettingsSession();
  return session ? db.getCardDefaults(session.user.id, id) : null;
}
export async function addAccount(input: AccountInput) {
  const session = await getSettingsSession();
  return session ? db.addAccount(session.user.id, input) : null;
}
export async function editAccount(id: string, input: AccountInput) {
  const session = await getSettingsSession();
  return session ? db.editAccount(session.user.id, id, input) : null;
}
export async function deleteAccount(id: string) {
  const session = await getSettingsSession();
  return session ? db.deleteAccount(session.user.id, id) : null;
}
export async function addTag(input: TagInput) {
  const session = await getSettingsSession();
  return session ? db.addTag(session.user.id, input) : null;
}
export async function editTag(id: string, input: TagInput) {
  const session = await getSettingsSession();
  return session ? db.editTag(session.user.id, id, input) : null;
}
export async function deleteTag(id: string) {
  const session = await getSettingsSession();
  return session ? db.deleteTag(session.user.id, id) : null;
}
export async function setAccountTag(id: string, tagId: string | null) {
  const session = await getSettingsSession();
  return session ? db.setAccountTag(session.user.id, id, tagId) : null;
}
export async function setCategoryTag(envelopeId: string, tagId: string, assigned: boolean) {
  const session = await getSettingsSession();
  return session ? db.setCategoryTag(session.user.id, envelopeId, tagId, assigned) : null;
}
export async function setCardDefaults(id: string, input: CardDefaults) {
  const session = await getSettingsSession();
  return session ? db.setCardDefaults(session.user.id, id, input) : null;
}
