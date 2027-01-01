/**
 * ActivitiesPage.tsx — Instructor → Activities (WP8 part B, docs/decisions/2026-12-instructor-activities.md §4b).
 *
 * An activity is what a Canvas assignment opens: an authored module (on the simulator or live SAP,
 * with its passing thresholds) or a Qualtrics survey. The ready activities here are the choices on
 * an unmapped assignment's setup page. One module can back several activities. Once an assignment
 * uses an activity, its module and simulator/live setting are locked; retiring hides it from the
 * setup page without breaking assignments that use it. Replaces Author → Surveys and
 * Instructor → Passing thresholds.
 */
import { useEffect, useState } from 'react';
import { adminApi, type ActivityList, type ActivityRow, type ActivityStatus, type ActivityInput } from '../../services/api';

/** The server's own message for an "API 4xx: {json}" error, else the error as is. */
const said = (e: any): string => {
  const m = /^API \d+: (.*)$/s.exec(String(e?.message ?? e));
  try { return m ? (JSON.parse(m[1])?.error?.message ?? m[1]) : String(e?.message ?? e); } catch { return m![1]; }
};

const field: React.CSSProperties = { display: 'block', width: '100%', padding: 8, marginTop: 4, boxSizing: 'border-box', fontSize: 14 };
const lbl: React.CSSProperties = { display: 'block', fontSize: 13, fontWeight: 600, marginTop: 12 };
const btn: React.CSSProperties = { padding: '6px 14px', borderRadius: 4, border: '1px solid #1e6b34', background: '#fff', color: '#1e6b34', cursor: 'pointer', fontSize: 13 };
const primary: React.CSSProperties = { ...btn, background: '#1e6b34', color: '#fff' };

const STATUS: Record<ActivityStatus, { text: string; color: string }> = {
  ready:               { text: 'Ready',                              color: '#1e6b34' },
  retired:             { text: 'Retired',                            color: '#777' },
  module_missing:      { text: 'Module not published',               color: '#a33' },
  module_incomplete:   { text: 'Module has no check-in questions',   color: '#a33' },
  sim_unconfigured:    { text: 'Simulator not set up',               color: '#a33' },
  survey_unconfigured: { text: 'Survey address not allowed',         color: '#a33' },
  answers_missing:     { text: 'Answers missing for checkpoints',    color: '#a33' },
};
const KIND = { sim: 'Simulator', live: 'Live SAP', survey: 'Qualtrics survey' } as const;

interface Form {
  editing?: string;            // activity ID when editing
  locked?: boolean;            // an assignment uses it
  ownModule?: boolean;         // made from an existing module, keeping its ID: its module is itself
  source: 'module' | 'survey';
  recipeModuleId: string;
  activityKind: 'sim' | 'live';
  surveyAddress: string;
  title: string;
  description: string;
  overallMin: string;
  dimensionFloor: string;
}

const blank = (d: ActivityList['defaults']): Form => ({
  source: 'module', recipeModuleId: '', activityKind: 'sim', surveyAddress: '', title: '', description: '',
  overallMin: String(d.overallMin), dimensionFloor: String(d.dimensionFloor),
});

export function ActivitiesPage() {
  const [data, setData]       = useState<ActivityList | null>(null);
  const [form, setForm]       = useState<Form | null>(null);
  const [error, setError]     = useState<string | null>(null);
  const [note, setNote]       = useState<string | null>(null);
  const [busy, setBusy]       = useState(false);
  const [showRetired, setShowRetired] = useState(false);

  async function load() {
    try { setData(await adminApi.admin.activities.list()); }
    catch (e) { setError(said(e)); }
  }
  useEffect(() => { void load(); }, []);

  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm(f => f && ({ ...f, [k]: e.target.value }));

  function chooseModule(id: string) {
    const m = data?.modules.find(x => x.moduleId === id);
    setForm(f => f && ({
      ...f, recipeModuleId: id,
      activityKind: m && !m.simAvailable ? 'live' : f.activityKind,
      title: f.title || m?.moduleTitle || '',
      description: f.description || m?.moduleDescription || '',
    }));
  }

  async function startEdit(a: ActivityRow) {
    setError(null); setNote(null);
    try {
      const { activity: d } = await adminApi.admin.activities.get(a.activityId);
      setForm({
        editing: a.activityId, locked: a.locked, ownModule: d.source === 'module' && !d.recipeModuleId, source: d.source,
        recipeModuleId: d.recipeModuleId ?? '', activityKind: d.activityKind === 'live' ? 'live' : 'sim',
        surveyAddress: d.surveyAddress, title: d.title, description: d.description,
        overallMin: String(d.overallMin), dimensionFloor: String(d.dimensionFloor),
      });
    } catch (e) { setError(said(e)); }
  }

  async function save() {
    if (!form) return;
    setBusy(true); setError(null); setNote(null);
    const num = (v: string) => (v.trim() === '' ? undefined : Number(v));
    const body: ActivityInput = {
      source: form.source, title: form.title, description: form.description,
      ...(form.source === 'survey'
        ? { surveyAddress: form.surveyAddress }
        : { overallMin: num(form.overallMin), dimensionFloor: num(form.dimensionFloor),
            ...(form.editing && (form.locked || form.ownModule) ? {} : { recipeModuleId: form.recipeModuleId, activityKind: form.activityKind }) }),
    };
    try {
      if (form.editing) {
        const { source: _s, ...patch } = body;
        await adminApi.admin.activities.update(form.editing, patch);
        setNote(`Saved "${form.title}".`);
      } else {
        await adminApi.admin.activities.create(body);
        setNote(`Added "${form.title}". It is now a choice on an unmapped Canvas assignment's setup page.`);
      }
      setForm(null);
      await load();
    } catch (e) { setError(said(e)); }
    finally { setBusy(false); }
  }

  async function retire(a: ActivityRow, retired: boolean) {
    if (retired && !window.confirm(`Retire "${a.title}"? It will no longer be offered on the setup page.`
      + (a.assignments ? ` The ${a.assignments} assignment(s) already using it keep working.` : ''))) return;
    setError(null); setNote(null);
    try { await adminApi.admin.activities.retire(a.activityId, retired); await load(); }
    catch (e) { setError(said(e)); }
  }

  async function adopt(moduleId: string, title: string) {
    setError(null); setNote(null);
    try {
      await adminApi.admin.activities.adopt(moduleId);
      setNote(`"${title}" is now an activity, keeping its ID, so assignments already using it are unaffected.`);
      await load();
    } catch (e) { setError(said(e)); }
  }

  if (!data) return <div>{error ? <p style={{ color: '#a33' }}>{error}</p> : <p style={{ color: '#888' }}>Loading…</p>}</div>;

  const shown = data.activities.filter(a => showRetired || !a.retired);
  const retiredCount = data.activities.filter(a => a.retired).length;
  const chosenModule = data.modules.find(m => m.moduleId === form?.recipeModuleId);

  return (
    <div style={{ maxWidth: 900 }}>
      <h2 style={{ color: '#1e6b34' }}>Activities</h2>
      <p style={{ color: '#666', fontSize: 14, lineHeight: 1.6 }}>
        An activity is what a Canvas assignment opens: an authored module, on the simulator or live SAP, or a
        Qualtrics survey. The <strong>ready</strong> activities here are the choices when an instructor opens an
        unmapped assignment in Canvas. One module can back several activities, for example once on the simulator
        and once on live SAP. Once an assignment uses an activity, its module and simulator/live setting are locked.
      </p>

      {error && <p role="alert" style={{ color: '#a33' }}>{error}</p>}
      {note && <p style={{ color: '#1e6b34' }}>{note}</p>}

      {!form && (
        <button type="button" style={primary} onClick={() => { setError(null); setNote(null); setForm(blank(data.defaults)); }}>
          + Add an activity
        </button>
      )}

      {form && (
        <div style={{ border: '1px solid #cfe0d6', borderRadius: 8, padding: 16, background: '#fbfdfc', marginBottom: 20 }}>
          <h3 style={{ marginTop: 0, fontSize: 16 }}>{form.editing ? `Edit "${form.title}"` : 'Add an activity'}</h3>

          {!form.editing && (
            <div style={{ display: 'flex', gap: 20, fontSize: 14 }}>
              <label><input type="radio" name="source" checked={form.source === 'module'}
                onChange={() => setForm(f => f && ({ ...f, source: 'module' }))} /> From an authored module</label>
              <label><input type="radio" name="source" checked={form.source === 'survey'}
                onChange={() => setForm(f => f && ({ ...f, source: 'survey' }))} /> Qualtrics survey</label>
            </div>
          )}

          {form.source === 'module' && (form.editing && (form.locked || form.ownModule) ? (
            <p style={{ fontSize: 13, color: '#8a5a00' }}>
              {form.locked
                ? 'Module and simulator/live are locked: an assignment already uses this activity.'
                : 'This activity was made from an existing module and keeps it.'} To change them, add a new activity.
            </p>
          ) : (
            <>
              <label style={lbl} htmlFor="act-module">Module</label>
              <select id="act-module" style={field} value={form.recipeModuleId} onChange={e => chooseModule(e.target.value)}>
                <option value="">Choose a published module…</option>
                {data.modules.map(m => (
                  <option key={m.moduleId} value={m.moduleId} disabled={!m.complete}>
                    {m.moduleTitle} (v{m.version}){m.complete ? '' : ' — no check-in questions yet'}
                  </option>
                ))}
              </select>
              <span style={lbl}>Runs on</span>
              <div style={{ display: 'flex', gap: 20, fontSize: 14, marginTop: 4 }}>
                <label style={{ color: chosenModule && !chosenModule.simAvailable ? '#aaa' : undefined }}>
                  <input type="radio" name="kind" checked={form.activityKind === 'sim'}
                    disabled={!!chosenModule && !chosenModule.simAvailable}
                    onChange={() => setForm(f => f && ({ ...f, activityKind: 'sim' }))} /> Simulator
                </label>
                <label><input type="radio" name="kind" checked={form.activityKind === 'live'}
                  onChange={() => setForm(f => f && ({ ...f, activityKind: 'live' }))} /> Live SAP</label>
              </div>
              {chosenModule && !chosenModule.simAvailable && (
                <p style={{ fontSize: 12, color: '#777', margin: '4px 0 0' }}>This module has no simulator assignment, so it runs on live SAP.</p>
              )}
            </>
          ))}

          {form.source === 'survey' && (
            <>
              <label style={lbl} htmlFor="act-address">Survey address</label>
              <input id="act-address" style={field} value={form.surveyAddress} onChange={set('surveyAddress')}
                placeholder="https://…/jfe/form/SV_…" />
              <p style={{ fontSize: 12, color: '#777', margin: '4px 0 0' }}>
                Allowed hosts: {data.hosts.length ? data.hosts.join(', ') : <em>none set (SURVEY_HOST_ALLOWLIST)</em>}.
                Each student can complete a survey once.
              </p>
            </>
          )}

          <label style={lbl} htmlFor="act-title">Title (on the setup page, and at the top of the activity for students)</label>
          <input id="act-title" style={field} value={form.title} onChange={set('title')} maxLength={200} />
          <label style={lbl} htmlFor="act-desc">Notes for staff (optional; students don't see them. Put what students read in the Canvas assignment's description)</label>
          <textarea id="act-desc" style={{ ...field, minHeight: 70 }} value={form.description} onChange={set('description')} maxLength={2000} />

          {form.source === 'module' && (
            <div style={{ display: 'flex', gap: 16 }}>
              <div style={{ flex: 1 }}>
                <label style={lbl} htmlFor="act-min">Passing score, overall (0–100)</label>
                <input id="act-min" style={field} type="number" min={0} max={100} value={form.overallMin} onChange={set('overallMin')} />
              </div>
              <div style={{ flex: 1 }}>
                <label style={lbl} htmlFor="act-floor">Lowest score allowed on any dimension (0–100)</label>
                <input id="act-floor" style={field} type="number" min={0} max={100} value={form.dimensionFloor} onChange={set('dimensionFloor')} />
              </div>
            </div>
          )}

          <div style={{ display: 'flex', gap: 10, marginTop: 16 }}>
            <button type="button" style={primary} disabled={busy} onClick={save}>{busy ? 'Saving…' : form.editing ? 'Save changes' : 'Add activity'}</button>
            <button type="button" style={btn} disabled={busy} onClick={() => setForm(null)}>Cancel</button>
          </div>
        </div>
      )}

      <h3 style={{ fontSize: 15, color: '#444', margin: '24px 0 10px' }}>
        Activities {retiredCount > 0 && (
          <label style={{ fontWeight: 400, fontSize: 13, marginLeft: 12 }}>
            <input type="checkbox" checked={showRetired} onChange={e => setShowRetired(e.target.checked)} /> Show retired ({retiredCount})
          </label>
        )}
      </h3>
      {shown.length === 0 && <p style={{ color: '#666', fontSize: 13 }}>No activities yet. Add one, or make an existing module an activity below.</p>}
      {shown.map(a => (
        <div key={a.activityId} style={{ border: '1px solid #ddd', borderRadius: 8, padding: '12px 16px', marginBottom: 10, background: '#fff', opacity: a.retired ? 0.7 : 1 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'baseline' }}>
            <div style={{ fontWeight: 600 }}>{a.title}</div>
            <span style={{ fontSize: 12, fontWeight: 600, color: STATUS[a.status].color }}>{STATUS[a.status].text}</span>
          </div>
          <div style={{ fontSize: 13, color: '#666', marginTop: 4 }}>
            {a.source === 'survey'
              ? <>Qualtrics survey · {a.surveyHost ?? 'no address'}</>
              : <>{a.moduleTitle ?? a.recipeModuleId}{a.moduleVersion ? ` (v${a.moduleVersion})` : ''} · {KIND[a.activityKind]} · pass at {a.overallMin}, no dimension below {a.dimensionFloor}</>}
            {' · '}{a.assignments === 0 ? 'not used by an assignment yet' : `used by ${a.assignments} assignment${a.assignments === 1 ? '' : 's'}`}
            {' · '}<code>{a.activityId}</code>
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <button type="button" style={btn} onClick={() => void startEdit(a)}>Edit</button>
            {a.retired
              ? <button type="button" style={btn} onClick={() => void retire(a, false)}>Restore</button>
              : <button type="button" style={{ ...btn, color: '#a33', borderColor: '#d8b4b4' }} onClick={() => void retire(a, true)}>Retire</button>}
          </div>
        </div>
      ))}

      {data.legacy.length > 0 && (
        <>
          <h3 style={{ fontSize: 15, color: '#444', margin: '28px 0 6px' }}>Published modules that are not activities yet</h3>
          <p style={{ fontSize: 13, color: '#666', marginTop: 0 }}>
            These are not offered on the setup page. Assignments already mapped to one keep working.
            Making one an activity keeps its ID, so those assignments become its assignments.
          </p>
          {data.legacy.map(l => (
            <div key={l.moduleId} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12,
              border: '1px dashed #ccc', borderRadius: 8, padding: '10px 16px', marginBottom: 8 }}>
              <div style={{ fontSize: 14 }}>
                {l.moduleTitle} <span style={{ color: '#777', fontSize: 13 }}>· {KIND[l.activityKind]}
                  {l.assignments ? ` · used by ${l.assignments} assignment${l.assignments === 1 ? '' : 's'}` : ''} · <code>{l.moduleId}</code></span>
              </div>
              <button type="button" style={btn} onClick={() => void adopt(l.moduleId, l.moduleTitle)}>Make it an activity</button>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
