/**
 * AccountsPage.tsx — who may sign in to the admin app, and with which roles (admin role only).
 *
 * One account per person (their email) with one or more roles. Roles are separate, and none
 * implies another: "admin" runs the platform and does not, by itself, read student, research or
 * authoring content. Changes take effect on the person's next request. The server refuses to
 * remove the last active admin.
 */
import { useEffect, useState } from 'react';
import { adminApi, AccountRow } from '../../services/api';
import { useAuthStore, AdminRole } from '../../store/authStore';
import { input, lbl, smallBtn } from '../../components/authoring/editors';

const ROLES: { role: AdminRole; what: string }[] = [
  { role: 'admin',      what: 'Runs the platform: accounts, settings, SAP account pool, audit log, grade retry. Does not include the three below.' },
  { role: 'instructor', what: 'Activities (what Canvas assignments open, with their passing thresholds), Canvas assignments, de-identified evaluations, reviews.' },
  { role: 'researcher', what: 'De-identified research data, consent and export.' },
  { role: 'author',     what: 'Writes and publishes modules and recipes.' },
];

/** The server's own message, from "API 409: {"error":{"message":...}}". */
function message(e: any): string {
  const text = String(e?.message ?? e);
  const json = text.slice(text.indexOf('{'));
  try { return JSON.parse(json)?.error?.message ?? text; } catch { return text; }
}

function RolePicker({ value, onChange, disabled }: { value: AdminRole[]; onChange: (r: AdminRole[]) => void; disabled?: boolean }) {
  return (
    <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
      {ROLES.map(({ role, what }) => (
        <label key={role} title={what} style={{ fontSize: 13, display: 'flex', gap: 4, alignItems: 'center' }}>
          <input type="checkbox" disabled={disabled} checked={value.includes(role)}
            onChange={e => onChange(e.target.checked ? [...value, role] : value.filter(r => r !== role))} />
          {role}
        </label>
      ))}
    </div>
  );
}

const sameRoles = (a: string[], b: string[]) => a.length === b.length && a.every(r => b.includes(r));

export function AccountsPage() {
  const me = useAuthStore(s => s.email);
  const [rows, setRows]       = useState<AccountRow[] | null>(null);
  const [draft, setDraft]     = useState<Record<string, AdminRole[]>>({});
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [msg, setMsg]         = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy]       = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const [newRoles, setNewRoles] = useState<AdminRole[]>([]);

  useEffect(() => { load(); }, []);

  async function load() {
    try {
      const { accounts } = await adminApi.admin.accounts.list();
      setRows(accounts);
      setDraft(Object.fromEntries(accounts.map(a => [a.email, a.roles as AdminRole[]])));
      setLoadErr(null);
    } catch (e: any) { setLoadErr(message(e)); }
  }

  async function run(fn: () => Promise<any>, okText: string) {
    setBusy(true); setMsg(null);
    try { await fn(); setMsg({ kind: 'ok', text: okText }); await load(); }
    catch (e: any) { setMsg({ kind: 'err', text: message(e) }); }
    finally { setBusy(false); }
  }

  const add = () => run(async () => {
    await adminApi.admin.accounts.create(newEmail, newRoles);
    setNewEmail(''); setNewRoles([]);
  }, 'Account added. They can sign in once they have a Cognito user for this address (created in the Cognito console).');

  if (loadErr) return <p style={{ color: '#8B2500' }}>Could not load accounts: {loadErr}</p>;
  if (!rows) return <p style={{ color: '#888' }}>Loading…</p>;

  return (
    <div>
      <h2 style={{ color: '#1e6b34', marginBottom: 4 }}>Accounts &amp; roles</h2>
      <p style={{ color: '#888', fontSize: 14, marginBottom: 20 }}>
        Each person signs in with their own email, through Cognito; the address here must match their Cognito user. A person may hold several roles; none includes another. Changes
        apply on their next click, without signing out.
      </p>
      {msg && (
        <p role="status" style={{ fontSize: 13, color: msg.kind === 'ok' ? '#1e6b34' : '#8B2500', marginBottom: 12 }}>{msg.text}</p>
      )}

      <section style={{ border: '1px solid #ddd', borderRadius: 8, padding: 20, background: '#fff', marginBottom: 24 }}>
        <h3 style={{ marginTop: 0, fontSize: 16 }}>Add a person</h3>
        <label style={lbl} htmlFor="new-email">Email address</label>
        <input id="new-email" style={{ ...input, maxWidth: 360, marginBottom: 12 }} type="email" value={newEmail}
          placeholder="name@example.org" onChange={e => setNewEmail(e.target.value)} />
        <RolePicker value={newRoles} onChange={setNewRoles} disabled={busy} />
        <div style={{ marginTop: 14 }}>
          <button onClick={add} disabled={busy || !newEmail.trim() || newRoles.length === 0}
            style={{ background: '#1e6b34', color: '#fff', border: 'none', borderRadius: 4, padding: '8px 18px', fontSize: 13,
              cursor: 'pointer', opacity: !newEmail.trim() || newRoles.length === 0 ? 0.5 : 1 }}>Add person</button>
        </div>
      </section>

      <section style={{ border: '1px solid #ddd', borderRadius: 8, background: '#fff' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr style={{ textAlign: 'left', background: '#E9F5EC' }}>
              <th style={{ padding: '10px 14px' }}>Person</th><th>Roles</th><th>Last sign-in</th><th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map(a => {
              const roles = draft[a.email] ?? (a.roles as AdminRole[]);
              const changed = !sameRoles(roles, a.roles) && roles.length > 0;
              return (
                <tr key={a.email} style={{ borderTop: '1px solid #eee', opacity: a.active ? 1 : 0.55 }}>
                  <td style={{ padding: '10px 14px' }}>
                    {a.email}{a.email === me && <span style={{ color: '#999' }}> (you)</span>}
                    {!a.active && <span style={{ color: '#8B2500' }}> — disabled</span>}
                  </td>
                  <td><RolePicker value={roles} disabled={busy} onChange={r => setDraft(d => ({ ...d, [a.email]: r }))} /></td>
                  <td style={{ color: '#777' }}>{a.lastSignInAt ? new Date(a.lastSignInAt).toLocaleString() : 'never'}</td>
                  <td style={{ whiteSpace: 'nowrap', padding: '0 14px' }}>
                    <button style={smallBtn} disabled={busy || !changed}
                      onClick={() => run(() => adminApi.admin.accounts.update(a.email, { roles }), `Roles saved for ${a.email}.`)}>Save roles</button>{' '}
                    <button style={smallBtn} disabled={busy}
                      onClick={() => run(() => adminApi.admin.accounts.update(a.email, { active: !a.active }),
                        a.active ? `${a.email} can no longer sign in.` : `${a.email} can sign in again.`)}>
                      {a.active ? 'Disable' : 'Enable'}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <dl style={{ fontSize: 12, color: '#777', marginTop: 20 }}>
        {ROLES.map(r => (<div key={r.role} style={{ marginBottom: 4 }}><dt style={{ display: 'inline', fontWeight: 600 }}>{r.role}: </dt><dd style={{ display: 'inline', margin: 0 }}>{r.what}</dd></div>))}
      </dl>
    </div>
  );
}
