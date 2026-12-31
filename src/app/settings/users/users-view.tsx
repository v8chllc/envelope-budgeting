"use client";

import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { cancelInvitation, disableUser, enableUser, getManagedUsers, inviteUser, resendInvitation } from "@/server/user-management";
import type { ManagedUser, UserChange, UserChangeResult, UserStatus } from "@/server/user-management-db";
import { formatKeyDate } from "../../mcp-key-reveal";
import { alertStyle, badgeStyle, deleteButton, fieldStyle, primaryButton, secondaryButton } from "../../transactions/styles";

const colors: Record<UserStatus, string> = {
  Owner: "border-indigo-100 bg-indigo-50 text-indigo-700",
  Active: "border-green-200 bg-green-50 text-green-700",
  Invited: "border-amber-200 bg-amber-50 text-amber-800",
  Off: "border-gray-200 bg-gray-50 text-gray-600",
};
const labels = {
  invite: "Send invitation", resend: "Send again", cancel: "Cancel invitation", disable: "Turn off access", enable: "Turn on access",
};
const actions = { invite: inviteUser, resend: resendInvitation, cancel: cancelInvitation, disable: disableUser, enable: enableUser };
const successes = {
  invite: "Invitation sent.", resend: "Invitation sent again.", cancel: "Invitation cancelled.", disable: "Access turned off.", enable: "Access turned on.",
};
const failures: Record<NonNullable<Extract<UserChangeResult, { ok: false }>["error"]>, string> = {
  "already-listed": "This person is already listed.",
  "invalid-email": "Enter a valid email address.",
  "invalid-action": "This action is no longer available. Check the current status.",
  "delivery-failed": "The invitation was kept, but the email could not be sent. Use Send again to retry.",
  unavailable: "Unable to update users. Please try again.",
};
const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "America/Chicago" });
const columns = "lg:grid-cols-[minmax(0,1.5fr)_minmax(5rem,0.9fr)_minmax(6rem,1fr)_minmax(8rem,0.9fr)_minmax(0,1.6fr)]";

function StatusBadge({ status }: { status: UserStatus }) {
  return <span className={`${badgeStyle} ${colors[status]}`}>{status}</span>;
}

function UserRow({ user, busy, onAction }: {
  user: ManagedUser; busy: boolean;
  onAction: (action: UserChange, email: string, trigger: HTMLButtonElement) => void;
}) {
  const joined = user.joinedAt ? dateFormat.format(user.joinedAt) : "—";
  const last = user.lastSignInAt ? formatKeyDate(user.lastSignInAt) : "Not recorded";
  const available: UserChange[] = user.status === "Invited" ? ["resend", "cancel"]
    : user.status === "Active" ? ["disable"] : user.status === "Off" ? ["enable"] : [];
  return <div role="row" className={`grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2 border-t border-gray-200 px-4 py-3 first:border-t-0 lg:items-center lg:gap-4 lg:px-5 ${columns}`}>
    <div role="cell" className="min-w-0">
      <div className="break-words font-medium text-gray-900">{user.email}</div>
      <div className="mt-1 text-xs text-gray-500 lg:hidden">
        {user.status === "Invited" ? "Hasn’t signed in yet" : <>Joined {joined} · Last sign-in {last}</>}
      </div>
    </div>
    <div role="cell" className="justify-self-end lg:justify-self-start"><StatusBadge status={user.status} /></div>
    <div role="cell" className="hidden text-gray-500 lg:block">{joined}</div>
    <div role="cell" className="hidden text-gray-500 lg:block">{user.status === "Invited" ? "—" : last}</div>
    <div role="cell" className={`col-span-2 min-h-0 flex-wrap gap-2 lg:col-span-1 lg:min-h-[38px] lg:flex ${available.length ? "flex" : "hidden"}`}>
      {available.map(action => <button key={action} type="button" className={secondaryButton} disabled={busy}
        onClick={event => onAction(action, user.email, event.currentTarget)}>{labels[action]}</button>)}
    </div>
  </div>;
}

export function UsersView({ initialUsers }: { initialUsers: ManagedUser[] }) {
  const [users, setUsers] = useState(initialUsers);
  const [inviting, setInviting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const [confirmEmail, setConfirmEmail] = useState("");
  const saving = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const inviteButton = useRef<HTMLButtonElement>(null);
  const restoreInviteFocus = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const heading = useId();
  const emailId = useId();

  useLayoutEffect(() => {
    if (!inviting && !busy && restoreInviteFocus.current) {
      restoreInviteFocus.current = false;
      inviteButton.current?.focus();
    }
  }, [inviting, busy]);

  function startInvite() {
    setNotice(undefined);
    setInviting(true);
  }

  function endInvite() {
    restoreInviteFocus.current = true;
    setInviting(false);
  }

  function dismiss() {
    dialog.current?.close();
    trigger.current?.focus();
  }

  async function run(action: UserChange, email: string) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setNotice(undefined);
    try {
      const result = await actions[action](email);
      const next = await getManagedUsers();
      if (!next) {
        setNotice({ text: "Unable to access users. Please reload the page.", error: true });
        return;
      }
      setUsers(next);
      if (action === "invite" && (result?.ok || result?.error === "delivery-failed")) endInvite();
      setNotice(result?.ok
        ? { text: successes[action], error: false }
        : { text: result ? failures[result.error] : "You do not have access to manage users.", error: true });
    } catch {
      setNotice({ text: failures.unavailable, error: true });
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  function onAction(action: UserChange, email: string, button: HTMLButtonElement) {
    if (action === "disable") {
      trigger.current = button;
      setConfirmEmail(email);
      dialog.current?.showModal();
      cancelButton.current?.focus();
      return;
    }
    void run(action, email);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run("invite", String(new FormData(event.currentTarget).get("email") ?? ""));
  }

  const ordered = [...users].sort((a, b) => Number(b.status === "Owner") - Number(a.status === "Owner") || a.email.localeCompare(b.email));
  return <section className="space-y-4 text-sm">
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-gray-500">Each person has their own budget. You can’t see theirs here. Turning off access keeps their data.</p>
      {!inviting && <button ref={inviteButton} type="button" className={primaryButton} disabled={busy} onClick={startInvite}>Invite someone</button>}
    </div>
    {inviting && <form onSubmit={submit} className="space-y-4 rounded-lg border border-gray-200 bg-white p-5">
      <h2 className="font-semibold">Invite someone</h2>
      <label className="block font-medium" htmlFor={emailId}>Email address
        <input autoFocus id={emailId} name="email" type="email" autoComplete="email" required className={fieldStyle} disabled={busy} />
      </label>
      <p className="text-gray-500">We’ll email them a link to the sign-in page. They can sign in the first time with Google or an email link using that address.</p>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primaryButton} disabled={busy}>Send invitation</button>
        <button type="button" className={secondaryButton} disabled={busy} onClick={endInvite}>Cancel</button>
      </div>
    </form>}
    {notice && <p role={notice.error ? "alert" : "status"} className={notice.error ? alertStyle : "rounded-md border border-green-200 bg-green-50 px-3 py-2 text-green-700"}>{notice.text}</p>}
    <div role="table" aria-label="Users" className="rounded-lg border border-gray-200 bg-white">
      <div role="row" className={`hidden gap-4 rounded-t-lg bg-gray-50 px-5 py-2.5 text-xs font-medium text-gray-500 lg:grid ${columns}`}>
        {["Email", "Status", "Joined", "Last sign-in", "Actions"].map(label => <span key={label} role="columnheader" className={label === "Actions" ? "sr-only" : undefined}>{label}</span>)}
      </div>
      {ordered.map(user => <UserRow key={user.email} user={user} busy={busy} onAction={onAction} />)}
    </div>
    {users.every(user => user.status === "Owner") && <p className="text-gray-500">Invite someone to give them access to their own budget.</p>}
    <dialog ref={dialog} aria-labelledby={heading} className="fixed m-auto w-[calc(100%-2rem)] max-w-md rounded-lg border border-gray-200 bg-white p-5 shadow-lg backdrop:bg-black/50" onCancel={event => {
      event.preventDefault();
      if (!saving.current) dismiss();
    }}>
      <h2 id={heading} className="break-words text-xl font-semibold">Turn off access for {confirmEmail}?</h2>
      <p className="mt-1 text-base text-gray-600">They’ll be signed out and their Claude key will stop working. Their budget is kept, and you can turn access back on.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={deleteButton} disabled={busy} onClick={() => { dismiss(); void run("disable", confirmEmail); }}>Turn off access</button>
        <button ref={cancelButton} type="button" className={secondaryButton} disabled={busy} onClick={dismiss}>Cancel</button>
      </div>
    </dialog>
  </section>;
}
