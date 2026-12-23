/**
 * AssignmentsPage.tsx — which CAP activity each Canvas assignment opens (task A7).
 *
 * Canvas sends no activity name in a launch, only an identifier for the placement (the
 * "resource link"). A placement appears here after its first launch, with the course and
 * assignment titles Canvas sent; staff choose the activity it opens. Until then the launch shows
 * students a "not set up yet" page.
 *
 * Test courses (docs/decisions/2026-12-test-mode.md): admins can mark a course as a test course,
 * where anyone may map assignments, the lifecycle test activity is offered and testers can start
 * over. With CAP_MODE=test on the server every course is a test course.
 */
import { useEffect, useState } from 'react';
import { adminApi } from '../../services/api';
import { useAuthStore } from '../../store/authStore';

interface Row {
  platformKey: string; linkKey: string;
  contextTitle: string | null; resourceLinkTitle: string | null;
  activityId: string | null; activityTitle: string | null;
  firstSeenAt: string | null; lastSeenAt: string | null;
  boundAt: string | null; boundBy: string | null;
}
interface Activity { moduleId: string; moduleTitle: string }
interface Course { platformKey: string; contextPart: string; title: string | null; test: boolean; setBy: string | null }

const cell: React.CSSProperties = { padding: '8px 10px', borderBottom: '1px solid #e5e5e5', fontSize: 14, verticalAlign: 'middle' };
const head: React.CSSProperties = { ...cell, fontWeight: 600, color: '#333', textAlign: 'left', background: '#f6f8f6' };
const btn: React.CSSProperties  = { border: 'none', borderRadius: 4, padding: '6px 14px', fontSize: 13, cursor: 'pointer' };

const when = (iso: string | null) => iso ? new Date(iso).toLocaleString() : '—';
const rowKey = (r: Row) => `${r.platformKey}\n${r.linkKey}`;
const courseKey = (platformKey: string, contextPart: string) => `${platformKey}\n${contextPart}`;

export function AssignmentsPage() {
  const [rows, setRows]             = useState<Row[]>([]);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [choice, setChoice]         = useState<Record<string, string>>({});
  const [busy, setBusy]             = useState<string | null>(null);
  const [error, setError]           = useState<string | null>(null);
  const [note, setNote]             = useState<string | null>(null);
  const [loaded, setLoaded]         = useState(false);
  const [mode, setMode]             = useState<'test' | 'production'>('production');
  const [courses, setCourses]       = useState<Course[]>([]);
  const isAdmin = useAuthStore(s => s.roles.includes('admin'));

  async function load() {
    try {
      const r = await adminApi.admin.bindings.list();
      setRows(r.bindings);
      setActivities(r.activities);
      setMode(r.serverMode);
      const marked = new Map(r.testCourses.map(t => [courseKey(t.platformKey, t.contextPart), t]));
      const seen = new Map<string, Course>();
      for (const b of r.bindings as Row[]) {
        const ctx = b.linkKey.split('|')[0];
        const k = courseKey(b.platformKey, ctx);
        if (!seen.has(k)) seen.set(k, { platformKey: b.platformKey, contextPart: ctx, title: b.contextTitle,
                                       test: marked.has(k), setBy: marked.get(k)?.setBy ?? null });
      }
      setCourses([...seen.values()]);
      setChoice(Object.fromEntries(r.bindings.map((b: Row) => [rowKey(b), b.activityId ?? ''])));
    } catch (e: any) { setError(said(e)); }
    finally { setLoaded(true); }
  }
  useEffect(() => { void load(); }, []);

  /** The server's own message for an "API 409: {json}" error, else the error as is. */
  const said = (e: any): string => {
    const m = /^API \d+: (.*)$/s.exec(String(e?.message ?? e));
    try { return m ? (JSON.parse(m[1])?.error?.message ?? m[1]) : String(e?.message ?? e); } catch { return m![1]; }
  };

  async function save(r: Row) {
    const activityId = choice[rowKey(r)];
    if (!activityId) return;
    setBusy(rowKey(r)); setError(null); setNote(null);
    try {
      try {
        await adminApi.admin.bindings.bind({ platformKey: r.platformKey, linkKey: r.linkKey, activityId });
      } catch (e: any) {
        if (!String(e.message).includes('CONFIRM_REBIND')) throw e;
        const ok = window.confirm(`"${r.resourceLinkTitle ?? 'This assignment'}" already opens another activity. `
          + 'Students who started it will start the new activity afresh. Change it?');
        if (!ok) return;
        await adminApi.admin.bindings.bind({ platformKey: r.platformKey, linkKey: r.linkKey, activityId, confirm: true });
      }
      setNote(`Saved: "${r.resourceLinkTitle ?? 'assignment'}" now opens ${activityId}.`);
      await load();
    } catch (e: any) { setError(said(e)); }
    finally { setBusy(null); }
  }

  async function unbind(r: Row) {
    if (!window.confirm(`Stop "${r.resourceLinkTitle ?? 'this assignment'}" opening an activity? The next launch will ask which activity it opens.`)) return;
    setBusy(rowKey(r)); setError(null); setNote(null);
    try {
      await adminApi.admin.bindings.unbind({ platformKey: r.platformKey, linkKey: r.linkKey });
      setNote(`"${r.resourceLinkTitle ?? 'Assignment'}" no longer opens an activity.`);
      await load();
    } catch (e: any) { setError(said(e)); }
    finally { setBusy(null); }
  }

  async function markCourse(c: Course, on: boolean) {
    const name = c.title ?? 'this course';
    const ask = on
      ? `Make "${name}" a test course? Anyone who launches its assignments, students included, can choose `
        + 'their activities, the lifecycle test activity is offered, and testers can start any activity over, '
        + 'surveys included. Never do this for a course with real students.'
      : `Remove the test mark from "${name}"? Production rules apply from each person's next launch.`;
    if (!window.confirm(ask)) return;
    const k = courseKey(c.platformKey, c.contextPart);
    setBusy(k); setError(null); setNote(null);
    try {
      await adminApi.admin.bindings.testCourse({ platformKey: c.platformKey, contextPart: c.contextPart, on });
      setNote(on ? `"${name}" is now a test course.` : `"${name}" follows production rules again.`);
      await load();
    } catch (e: any) { setError(said(e)); }
    finally { setBusy(null); }
  }

  return (
    <div style={{ maxWidth: 1100 }}>
      <h2 style={{ color: '#1e6b34' }}>Canvas assignments</h2>
      <p style={{ color: '#666', fontSize: 14, lineHeight: 1.6 }}>
        Which activity each Canvas assignment opens. The first launch of an assignment asks which
        activity it opens; this page shows the choices made and lets you change them. Each activity
        can be used by one assignment per course. An assignment appears here after its first launch.
      </p>

      {error && <p style={{ color: '#a33' }}>{error}</p>}
      {note  && <p style={{ color: '#1e6b34' }}>{note}</p>}

      {loaded && mode === 'test' && (
        <p style={{ fontSize: 14, color: '#7a4b00', background: '#fff4e0', border: '1px solid #f0d9a8', borderRadius: 6, padding: '10px 14px' }}>
          <strong>This server is in test mode</strong> (CAP_MODE=test): every course on it is a test course.
          Anyone may map assignments, the lifecycle test activity is offered, and testers can start over.
          Never use it for real students.
        </p>
      )}

      {courses.length > 0 && (
        <>
          <h3 style={{ fontSize: 16, color: '#333', marginBottom: 4 }}>Courses</h3>
          <p style={{ color: '#666', fontSize: 13, marginTop: 0 }}>
            In a test course anyone may map assignments, the lifecycle test activity is offered, and testers can
            start an activity over. Elsewhere only Canvas instructors, TAs and designers may map an assignment.
            {!isAdmin && ' Only admins can change this.'}
          </p>
          <table style={{ borderCollapse: 'collapse', width: '100%', marginBottom: 24 }}>
            <tbody>
              {courses.map(c => {
                const k = courseKey(c.platformKey, c.contextPart);
                const test = mode === 'test' || c.test;
                return (
                  <tr key={k} style={{ background: test ? '#fff4e0' : undefined }}>
                    <td style={cell}>{c.title ?? <em style={{ color: '#888' }}>untitled</em>}</td>
                    <td style={cell}>
                      {test ? <strong style={{ color: '#7a4b00' }}>Test course</strong> : 'Production rules'}
                      {c.test && c.setBy && <div style={{ fontSize: 12, color: '#888' }}>marked by {c.setBy}</div>}
                    </td>
                    <td style={{ ...cell, whiteSpace: 'nowrap', textAlign: 'right' }}>
                      {isAdmin && (
                        <button onClick={() => markCourse(c, !c.test)} disabled={busy === k}
                          style={{ ...btn, background: '#fff', color: c.test ? '#a33' : '#7a4b00',
                                   border: `1px solid ${c.test ? '#e0c0c0' : '#f0d9a8'}` }}>
                          {c.test ? 'Remove test mark' : 'Make test course'}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <h3 style={{ fontSize: 16, color: '#333', marginBottom: 8 }}>Assignments</h3>
        </>
      )}

      {loaded && rows.length === 0 && !error && (
        <p style={{ fontSize: 14, color: '#555', background: '#f4faf6', border: '1px solid #dfe7e0', borderRadius: 6, padding: '10px 14px' }}>
          No assignments yet. Launch each assignment once from Canvas, then reload this page.
        </p>
      )}

      {rows.length > 0 && (
        <table style={{ borderCollapse: 'collapse', width: '100%' }}>
          <thead>
            <tr>
              <th style={head}>Course</th>
              <th style={head}>Assignment</th>
              <th style={head}>Opens</th>
              <th style={head}>Last launched</th>
              <th style={head}></th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => {
              const k = rowKey(r);
              const changed = (choice[k] ?? '') !== (r.activityId ?? '');
              return (
                <tr key={k} style={{ background: r.activityId ? undefined : '#fffbea' }}>
                  <td style={cell}>{r.contextTitle ?? <em style={{ color: '#888' }}>untitled</em>}</td>
                  <td style={cell}>
                    {r.resourceLinkTitle ?? <em style={{ color: '#888' }}>untitled</em>}
                    {!r.activityId && <div style={{ fontSize: 12, color: '#8a6d00' }}>Not set up</div>}
                  </td>
                  <td style={cell}>
                    <select value={choice[k] ?? ''} disabled={busy === k}
                      onChange={e => setChoice(c => ({ ...c, [k]: e.target.value }))}
                      style={{ padding: '6px 8px', border: '1px solid #ccc', borderRadius: 4, fontSize: 14, maxWidth: 320 }}>
                      <option value="">— choose an activity —</option>
                      {activities.map(a => <option key={a.moduleId} value={a.moduleId}>{a.moduleTitle} ({a.moduleId})</option>)}
                      {r.activityId && !activities.some(a => a.moduleId === r.activityId) &&
                        <option value={r.activityId}>{r.activityId} (not published)</option>}
                    </select>
                  </td>
                  <td style={cell}>{when(r.lastSeenAt)}</td>
                  <td style={{ ...cell, whiteSpace: 'nowrap' }}>
                    <button onClick={() => save(r)} disabled={busy === k || !choice[k] || !changed}
                      style={{ ...btn, background: changed && choice[k] ? '#1e6b34' : '#c9d6cc', color: '#fff', marginRight: 6 }}>
                      {busy === k ? 'Saving…' : 'Save'}
                    </button>
                    {r.activityId && (
                      <button onClick={() => unbind(r)} disabled={busy === k}
                        style={{ ...btn, background: '#fff', color: '#a33', border: '1px solid #e0c0c0' }}>
                        Unset
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
