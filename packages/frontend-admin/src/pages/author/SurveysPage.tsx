/**
 * SurveysPage.tsx — survey activities (work package 7, S2).
 *
 * A survey activity sends the student to an outside survey (Qualtrics) with a one-time ticket;
 * Qualtrics asks CAP whose response it is and tells CAP when it is finished. Here an author sets
 * its title, description and survey address. The address must be https on an allowed host.
 */
import { useEffect, useState } from 'react';
import { adminApi, type SurveyActivity } from '../../services/api';

const EMPTY: SurveyActivity = { moduleId: '', moduleTitle: '', moduleDescription: '', surveyAddress: '' };

/** The server's own message for an "API 4xx: {json}" error, else the error as is. */
const said = (e: any): string => {
  const m = /^API \d+: (.*)$/s.exec(String(e?.message ?? e));
  try { return m ? (JSON.parse(m[1])?.error?.message ?? m[1]) : String(e?.message ?? e); } catch { return m![1]; }
};

const field: React.CSSProperties = { display: 'block', width: '100%', padding: 8, marginTop: 4, boxSizing: 'border-box' };

export function SurveysPage() {
  const [surveys, setSurveys] = useState<SurveyActivity[]>([]);
  const [hosts, setHosts]     = useState<string[]>([]);
  const [form, setForm]       = useState<SurveyActivity>(EMPTY);
  const [editing, setEditing] = useState(false);
  const [error, setError]     = useState<string | null>(null);
  const [note, setNote]       = useState<string | null>(null);
  const [busy, setBusy]       = useState(false);

  async function load() {
    try { const r = await adminApi.admin.surveys.list(); setSurveys(r.surveys); setHosts(r.hosts); }
    catch (e) { setError(said(e)); }
  }
  useEffect(() => { void load(); }, []);

  async function save() {
    setBusy(true); setError(null); setNote(null);
    try {
      const r = await adminApi.admin.surveys.save(form);
      setNote(`Saved "${r.survey.moduleTitle}". Choose it for its Canvas assignment on that assignment's first launch.`);
      setForm(EMPTY); setEditing(false);
      await load();
    } catch (e) { setError(said(e)); }
    finally { setBusy(false); }
  }

  const set = (k: keyof SurveyActivity) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm(f => ({ ...f, [k]: e.target.value }));

  return (
    <div style={{ maxWidth: 900 }}>
      <h2 style={{ color: '#1e6b34' }}>Surveys</h2>
      <p style={{ color: '#666', fontSize: 14, lineHeight: 1.6 }}>
        A survey activity sends the student to a Qualtrics survey with a one-time ticket. Qualtrics
        asks CAP for the student's learner key and tells CAP when the survey is finished; CAP then
        marks it complete and sends the grade to Canvas. Each student can complete it once.
        Allowed survey hosts: {hosts.length ? hosts.join(', ') : <em>none set (SURVEY_HOST_ALLOWLIST)</em>}.
      </p>

      {error && <p style={{ color: '#a33' }}>{error}</p>}
      {note  && <p style={{ color: '#1e6b34' }}>{note}</p>}

      {surveys.length > 0 && (
        <table style={{ borderCollapse: 'collapse', width: '100%', marginBottom: 24 }}>
          <thead><tr>
            {['Activity ID', 'Title', 'Survey address', ''].map(h =>
              <th key={h} style={{ textAlign: 'left', borderBottom: '1px solid #ddd', padding: '6px 8px', fontSize: 13 }}>{h}</th>)}
          </tr></thead>
          <tbody>
            {surveys.map(s => (
              <tr key={s.moduleId}>
                <td style={{ padding: '6px 8px', fontFamily: 'monospace', fontSize: 13 }}>{s.moduleId}</td>
                <td style={{ padding: '6px 8px' }}>{s.moduleTitle}</td>
                <td style={{ padding: '6px 8px', fontSize: 13, wordBreak: 'break-all' }}>{s.surveyAddress}</td>
                <td style={{ padding: '6px 8px' }}>
                  <button onClick={() => { setForm(s); setEditing(true); setNote(null); setError(null); }}>Edit</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3>{editing ? `Edit ${form.moduleId}` : 'New survey activity'}</h3>
      <label style={{ display: 'block', marginBottom: 12 }}>Activity ID
        <input style={field} value={form.moduleId} onChange={set('moduleId')} disabled={editing}
          placeholder="consent-survey" />
      </label>
      <label style={{ display: 'block', marginBottom: 12 }}>Title (students see it)
        <input style={field} value={form.moduleTitle} onChange={set('moduleTitle')} placeholder="Beginning of course survey" />
      </label>
      <label style={{ display: 'block', marginBottom: 12 }}>Description (students see it)
        <textarea style={{ ...field, minHeight: 70 }} value={form.moduleDescription} onChange={set('moduleDescription')} />
      </label>
      <label style={{ display: 'block', marginBottom: 12 }}>Survey address (the Qualtrics anonymous link)
        <input style={field} value={form.surveyAddress} onChange={set('surveyAddress')} placeholder="https://…qualtrics.com/jfe/form/SV_…" />
      </label>
      <button onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
      {editing && <button style={{ marginLeft: 8 }} onClick={() => { setForm(EMPTY); setEditing(false); }}>Cancel</button>}
    </div>
  );
}
