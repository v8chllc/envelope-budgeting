"use server";

import "server-only";
import { getSettingsSession } from "./session";
import * as db from "./ledger-operations-db";
import type { AccountInput, CardDefaults, TagInput, TransactionInput, TransactionEdit } from "./ledger-operations-db";

export async function getAccounts() {
  const session = await getSettingsSession();
  return session ? db.getAccounts(session.user.id) : null;
}
export async function getAccountsView() {
  const session = await getSettingsSession();
  return session ? db.getAccountsView(session.user.id) : null;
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

export async function getTransactions() {
  const session = await getSettingsSession();
  return session ? db.getTransactions(session.user.id) : null;
}
export async function getTransaction(id: string) {
  const session = await getSettingsSession();
  return session ? db.getTransaction(session.user.id, id) : null;
}
export async function getBatches() {
  const session = await getSettingsSession();
  return session ? db.getBatches(session.user.id) : null;
}
export async function getBatch(id: string) {
  const session = await getSettingsSession();
  return session ? db.getBatch(session.user.id, id) : null;
}
export async function getChangeLog() {
  const session = await getSettingsSession();
  return session ? db.getChangeLog(session.user.id) : null;
}
export async function addTransaction(input: TransactionInput) {
  const session = await getSettingsSession();
  return session ? db.addTransaction(session.user.id, input) : null;
}
export async function editTransaction(id: string, input: TransactionEdit) {
  const session = await getSettingsSession();
  return session ? db.editTransaction(session.user.id, id, input) : null;
}
export async function deleteTransaction(id: string) {
  const session = await getSettingsSession();
  return session ? db.deleteTransaction(session.user.id, id) : null;
}
export async function saveBatch(inputs: TransactionInput[]) {
  const session = await getSettingsSession();
  return session ? db.saveBatch(session.user.id, inputs) : null;
}
export async function undoBatch(id: string) {
  const session = await getSettingsSession();
  return session ? db.undoBatch(session.user.id, id) : null;
}

export async function getBalances() {
  const session = await getSettingsSession();
  return session ? db.getBalances(session.user.id) : null;
}
