import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity as ActivityIcon, Eye, Download, Plus, Pencil, Trash2, LogIn, ShieldAlert,
  Users, RefreshCw, Search, ChevronDown, ChevronRight, Lock, History,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import {
  PageHeader, StatGrid, StatCard, Segmented, Card, Avatar, Pill, SearchInput, Button, EmptyState, Panel,
} from '../components/studio';
import { T, TONES, LABEL, SP } from '../theme';

/**
 * The activity log: who opened what, and every change, field by field.
 *
 * Read by one person (the owner account), so it is written to be skimmed:
 * one plain sentence per thing that happened, newest first, grouped by day.
 * The side effects of one click (a status change also updating its Tracker
 * task) are tucked under the change that caused them, and repeated opens of
 * the same page are folded into one line with a count.
 */

const KIND = {
  view: { icon: Eye, tone: 'grey' },
  export: { icon: Download, tone: 'teal' },
  create: { icon: Plus, tone: 'green' },
  update: { icon: Pencil, tone: 'amber' },
  delete: { icon: Trash2, tone: 'red' },
  login: { icon: LogIn, tone: 'blue' },
  login_failed: { icon: ShieldAlert, tone: 'red' },
};
const CHANGE_KINDS = new Set(['create', 'update', 'delete']);

const RANGES = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
];

const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };

const rangeBounds = (range) => {
  const today = startOfDay(new Date());
  const days = (n) => new Date(today.getTime() - n * 86400000);
  if (range === 'yesterday') return { from: days(1), to: today };
  if (range === '7d') return { from: days(6), to: null };
  if (range === '30d') return { from: days(29), to: null };
  return { from: today, to: null };
};

const timeOf = (iso) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });

const dayLabel = (iso) => {
  const d = startOfDay(iso).getTime();
  const today = startOfDay(new Date()).getTime();
  if (d === today) return 'Today';
  if (d === today - 86400000) return 'Yesterday';
  return new Date(iso).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' });
};

/** Fold the raw entries into what a person would call "one thing that happened". */
const buildRows = (items) => {
  const byRequest = new Map();
  for (const e of items) {
    if (CHANGE_KINDS.has(e.kind) && e.requestId) {
      if (!byRequest.has(e.requestId)) byRequest.set(e.requestId, []);
      byRequest.get(e.requestId).push(e);
    }
  }
  const rows = [];
  const seen = new Set();
  for (const e of items) {
    if (CHANGE_KINDS.has(e.kind) && e.requestId) {
      if (seen.has(e.requestId)) continue;
      seen.add(e.requestId);
      const group = byRequest.get(e.requestId);
      // items are newest-first, so the first write of the click is the last one here
      const primary = group[group.length - 1];
      rows.push({ key: primary._id, entry: primary, linked: group.slice(0, -1).reverse(), count: 1 });
      continue;
    }
    const prev = rows[rows.length - 1];
    if (prev && e.kind === 'view' && prev.entry.kind === 'view'
      && prev.entry.actor.id === e.actor.id && prev.entry.area === e.area && prev.entry.recordName === e.recordName) {
      prev.count += 1;
      continue;
    }
    rows.push({ key: e._id, entry: e, linked: [], count: 1 });
  }
  const days = [];
  for (const r of rows) {
    const label = dayLabel(r.entry.createdAt);
    if (!days.length || days[days.length - 1].label !== label) days.push({ label, rows: [] });
    days[days.length - 1].rows.push(r);
  }
  return days;
};

const B = ({ children }) => <strong style={{ color: T.heading, fontWeight: 600 }}>{children}</strong>;

/** "Aarti Yadav changed Suyash Kelkar in Society Reg." */
const Sentence = ({ e, count }) => {
  const who = <B>{e.actor?.name || 'System'}</B>;
  const rec = e.recordName ? <B>{e.recordName}</B> : null;
  const area = e.area;
  let rest;
  switch (e.kind) {
    case 'update': rest = <> changed {rec || 'a record'} in {area}</>; break;
    case 'create': rest = <> added {rec || 'a record'} to {area}</>; break;
    case 'delete': rest = <> deleted {rec || 'a record'} from {area}</>; break;
    case 'view': rest = rec ? <> opened {rec} in {area}</> : <> opened <B>{area}</B></>; break;
    case 'export': rest = <> {e.summary?.replace(/^exported/, 'downloaded')}</>; break;
    case 'login': rest = <> signed in</>; break;
    case 'login_failed':
      rest = <> tried to sign in and failed — {e.meta?.reason || 'unknown reason'}{e.actor?.id ? '' : <> (typed <B>{e.meta?.email || e.actor?.email}</B>)</>}</>;
      break;
    default: rest = <> {e.summary}</>;
  }
  return (
    <span style={{ fontSize: '14px', color: T.body, lineHeight: 1.5 }}>
      {who}{rest}
      {count > 1 && <span style={{ color: T.faint }}> · {count} times</span>}
    </span>
  );
};

const Value = ({ v, strike }) => (v
  ? <span style={{ color: strike ? TONES.red.fg : TONES.green.fg, textDecoration: strike ? 'line-through' : 'none', fontWeight: strike ? 400 : 600, wordBreak: 'break-word' }}>{v}</span>
  : <span style={{ color: T.faint, fontStyle: 'italic' }}>empty</span>);

const SHOW_CHANGES = 6;

const ChangeList = ({ changes }) => {
  const [all, setAll] = useState(false);
  if (!changes?.length) return null;
  const shown = all ? changes : changes.slice(0, SHOW_CHANGES);
  return (
    <div style={{ marginTop: '8px', borderLeft: `2px solid ${T.border}`, paddingLeft: '12px', display: 'grid', gap: '5px' }}>
      {shown.map((c, i) => (
        <div key={i} style={{ display: 'grid', gridTemplateColumns: 'minmax(140px, 220px) 1fr', gap: '12px', fontSize: '13px', alignItems: 'baseline' }}>
          <span style={{ color: T.muted }}>{c.field}</span>
          <span>
            {c.from || !c.to ? <><Value v={c.from} strike /> <span style={{ color: T.faint, margin: '0 4px' }}>→</span> </> : null}
            <Value v={c.to} />
          </span>
        </div>
      ))}
      {changes.length > SHOW_CHANGES && (
        <button type="button" onClick={() => setAll((x) => !x)} style={linkBtn}>
          {all ? 'Show fewer' : `Show all ${changes.length} changes`}
        </button>
      )}
    </div>
  );
};

const linkBtn = {
  justifySelf: 'start', background: 'none', border: 'none', padding: 0, cursor: 'pointer',
  color: TONES.blue.fg, fontSize: '12.5px', fontWeight: 600,
};

const Snapshot = ({ id }) => {
  const { authFetch } = useAuth();
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(false);
  const toggle = async () => {
    if (!open && !data) {
      const res = await authFetch(`/api/activity/${id}/snapshot`);
      if (res.ok) setData((await res.json()).snapshot);
    }
    setOpen((x) => !x);
  };
  return (
    <div style={{ marginTop: '6px' }}>
      <button type="button" onClick={toggle} style={linkBtn}>{open ? 'Hide the deleted record' : 'See what was deleted'}</button>
      {open && data && (
        <pre style={{
          marginTop: '6px', maxHeight: '280px', overflow: 'auto', padding: '10px 12px', borderRadius: '8px',
          background: T.bg, border: `1px solid ${T.border}`, fontSize: '11.5px', color: T.body, whiteSpace: 'pre-wrap',
        }}>{JSON.stringify(data, null, 2)}</pre>
      )}
    </div>
  );
};

const Entry = ({ row }) => {
  const { entry: e, linked, count } = row;
  const [showLinked, setShowLinked] = useState(false);
  const k = KIND[e.kind] || KIND.view;
  const c = TONES[k.tone];
  const Icon = k.icon;
  /* A view is the least important thing on this page and the most frequent,
     so it gets one tight line; the device moves into the time's tooltip. */
  const quiet = e.kind === 'view';
  const where = [e.device, e.ip && `IP ${e.ip}`].filter(Boolean).join(' · ');
  const chip = quiet ? 24 : 30;
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `72px ${chip}px 1fr`, gap: '12px', alignItems: quiet ? 'center' : 'start', padding: quiet ? '7px 0' : '13px 0', borderBottom: `1px solid ${T.border}` }}>
      <span style={{ fontSize: '12.5px', color: T.faint, paddingTop: quiet ? 0 : '6px', whiteSpace: 'nowrap' }} title={where || undefined}>{timeOf(e.createdAt)}</span>
      <span style={{
        width: `${chip}px`, height: `${chip}px`, borderRadius: '8px', background: c.bg, border: `1px solid ${c.bd}`,
        display: 'flex', alignItems: 'center', justifyContent: 'center', color: c.fg,
      }}>
        <Icon style={{ width: quiet ? '12px' : '14px', height: quiet ? '12px' : '14px' }} />
      </span>
      <div style={{ minWidth: 0, paddingTop: quiet ? 0 : '4px' }}>
        <Sentence e={e} count={count} />
        {!quiet && e.device && <div style={{ fontSize: '11.5px', color: T.faint, marginTop: '2px' }} title={e.ip ? `IP ${e.ip}` : undefined}>{e.device}</div>}
        <ChangeList changes={e.changes} />
        {e.kind === 'delete' && e.hasSnapshot && <Snapshot id={e._id} />}
        {linked.length > 0 && (
          <div style={{ marginTop: '8px' }}>
            <button type="button" onClick={() => setShowLinked((x) => !x)} style={{ ...linkBtn, display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
              {showLinked ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              This also updated {linked.length} linked record{linked.length === 1 ? '' : 's'}
            </button>
            {showLinked && (
              <div style={{ marginTop: '6px', paddingLeft: '12px', display: 'grid', gap: '10px' }}>
                {linked.map((l) => (
                  <div key={l._id} style={{ fontSize: '13px', color: T.body }}>
                    <span style={{ color: T.muted }}>{l.area}: </span>
                    {l.kind === 'create' ? 'added' : l.kind === 'delete' ? 'deleted' : 'changed'} <B>{l.recordName || 'a record'}</B>
                    <ChangeList changes={l.changes} />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

const PersonRow = ({ p, active, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    style={{
      display: 'flex', alignItems: 'center', gap: '10px', width: '100%', textAlign: 'left',
      padding: '10px', borderRadius: '10px', cursor: 'pointer',
      background: active ? TONES.indigo.bg : 'transparent',
      border: `1px solid ${active ? TONES.indigo.bd : 'transparent'}`,
    }}
  >
    <Avatar name={p.name} size={34} tone={p.id === 'system' ? 'grey' : 'auto'} />
    <span style={{ minWidth: 0, flex: 1 }}>
      <span style={{ display: 'block', fontSize: '13.5px', fontWeight: 600, color: T.heading, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {p.id === 'system' ? 'System (automatic jobs)' : p.name}
      </span>
      <span style={{ display: 'block', fontSize: '11.5px', color: T.faint }}>
        Last: {timeOf(p.lastSeen)}{dayLabel(p.lastSeen) !== 'Today' ? `, ${dayLabel(p.lastSeen)}` : ''}{p.lastArea ? ` · ${p.lastArea}` : ''}
      </span>
      <span style={{ display: 'flex', gap: '6px', marginTop: '5px' }}>
        <Pill tone="grey" icon={Eye}>{p.views}</Pill>
        <Pill tone={p.changes ? 'amber' : 'grey'} icon={Pencil}>{p.changes}</Pill>
      </span>
    </span>
  </button>
);

const PAGE = 100;

const Activity = () => {
  const { authFetch } = useAuth();
  const [range, setRange] = useState('today');
  const [kind, setKind] = useState('all');
  const [actor, setActor] = useState('');
  const [area, setArea] = useState('');
  const [query, setQuery] = useState('');
  const q = useDebouncedValue(query, 300);
  const [items, setItems] = useState([]);
  const [hasMore, setHasMore] = useState(false);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);

  const params = useMemo(() => {
    const { from, to } = rangeBounds(range);
    const p = new URLSearchParams({ from: from.toISOString(), limit: String(PAGE) });
    if (to) p.set('to', to.toISOString());
    if (kind !== 'all') p.set('kind', kind);
    if (actor) p.set('actor', actor);
    if (area) p.set('area', area);
    if (q.trim()) p.set('q', q.trim());
    return p;
    // `tick` re-reads "now" so a refresh picks up entries since the last load
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, kind, actor, area, q, tick]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const sumParams = new URLSearchParams(params);
        ['kind', 'actor', 'area', 'q', 'limit'].forEach((k) => sumParams.delete(k));
        const [listRes, sumRes] = await Promise.all([
          authFetch(`/api/activity?${params}`),
          authFetch(`/api/activity/summary?${sumParams}`),
        ]);
        if (!alive) return;
        if (!listRes.ok || !sumRes.ok) throw new Error('Could not load the activity log');
        const list = await listRes.json();
        const sum = await sumRes.json();
        if (!alive) return;
        setItems(list.items);
        setHasMore(list.hasMore);
        setSummary(sum);
        setError('');
      } catch (err) {
        if (alive) setError(err.message || 'Could not load the activity log');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [params, authFetch]);

  // Today's view keeps itself current.
  useEffect(() => {
    if (range !== 'today') return undefined;
    const id = setInterval(() => setTick((t) => t + 1), 60000);
    return () => clearInterval(id);
  }, [range]);

  const loadMore = useCallback(async () => {
    const last = items[items.length - 1];
    if (!last) return;
    const p = new URLSearchParams(params);
    p.set('before', last.createdAt);
    const res = await authFetch(`/api/activity?${p}`);
    if (!res.ok) return;
    const data = await res.json();
    setItems((prev) => [...prev, ...data.items]);
    setHasMore(data.hasMore);
  }, [items, params, authFetch]);

  const days = useMemo(() => buildRows(items), [items]);
  const counts = summary?.counts || { views: 0, changes: 0, logins: 0, failedLogins: 0 };
  const people = summary?.people || [];
  const humans = people.filter((p) => p.id !== 'system');
  const rangeLabel = RANGES.find((r) => r.value === range)?.label.toLowerCase();

  return (
    <div style={{ padding: '26px 30px 50px', maxWidth: '1560px', margin: '0 auto' }}>
      <PageHeader
        title="Activity"
        subtitle="Who opened what in the hub, and every change they made, field by field."
        actions={<Button variant="ghost" icon={RefreshCw} onClick={() => setTick((t) => t + 1)}>Refresh</Button>}
      />

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: SP.snug, flexWrap: 'wrap', marginBottom: SP.block }}>
        <Segmented options={RANGES} value={range} onChange={setRange} />
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', color: T.faint }}>
          <Lock size={13} /> Only you can see this page
        </span>
      </div>

      <StatGrid>
        <StatCard icon={Users} tone="indigo" label="People active" value={humans.length} caption={humans.slice(0, 3).map((p) => p.name.split(' ')[0]).join(', ') || `No one ${rangeLabel}`} />
        <StatCard icon={Eye} tone="grey" label="Pages & records opened" value={counts.views} onClick={() => setKind(kind === 'views' ? 'all' : 'views')} active={kind === 'views'} />
        <StatCard icon={Pencil} tone="amber" label="Changes made" value={counts.changes} caption="Added, edited or deleted" onClick={() => setKind(kind === 'changes' ? 'all' : 'changes')} active={kind === 'changes'} />
        <StatCard
          icon={counts.failedLogins ? ShieldAlert : LogIn}
          tone={counts.failedLogins ? 'red' : 'blue'}
          label="Sign-ins"
          value={counts.logins}
          caption={counts.failedLogins ? `${counts.failedLogins} failed attempt${counts.failedLogins === 1 ? '' : 's'}` : 'No failed attempts'}
          onClick={() => setKind(kind === 'logins' ? 'all' : 'logins')}
          active={kind === 'logins'}
        />
      </StatGrid>

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 290px', gap: SP.block, alignItems: 'start' }}>
        <div style={{ minWidth: 0 }}>
          <Panel style={{ display: 'flex', gap: SP.snug, alignItems: 'center', flexWrap: 'wrap' }}>
            <Segmented
              value={kind}
              onChange={setKind}
              options={[
                { value: 'all', label: 'Everything' },
                { value: 'changes', label: 'Changes', icon: Pencil },
                { value: 'views', label: 'Views', icon: Eye },
                { value: 'logins', label: 'Sign-ins', icon: LogIn },
              ]}
            />
            <select
              value={area}
              onChange={(ev) => setArea(ev.target.value)}
              className="sc-control"
              style={{ padding: '9px 12px', borderRadius: '9px', border: `1px solid ${T.border}`, background: T.surface, color: T.heading, fontSize: '13px', cursor: 'pointer' }}
            >
              <option value="">All sections</option>
              {(summary?.areas || []).map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
            <SearchInput
              icon={Search}
              placeholder="Search a name, field or value…"
              value={query}
              onChange={(ev) => setQuery(ev.target.value)}
              style={{ flex: 1, minWidth: '200px' }}
            />
          </Panel>

          <Card icon={History} title="What happened" description="Newest first. Times are in your local time." tone="indigo" bodyStyle={{ paddingTop: 0 }}>
            {error && <p style={{ color: TONES.red.fg, fontSize: '13.5px', paddingTop: SP.base }}>{error}</p>}
            {!error && loading && <p style={{ color: T.faint, fontSize: '13.5px', paddingTop: SP.base }}>Loading…</p>}
            {!error && !loading && days.length === 0 && (
              <EmptyState icon={ActivityIcon} title={`Nothing recorded ${rangeLabel}`}>
                {actor || area || q || kind !== 'all'
                  ? 'Try clearing the filters.'
                  : 'The log only covers activity since it was switched on. Anything earlier was never recorded.'}
              </EmptyState>
            )}
            {days.map((d) => (
              <div key={d.label}>
                <div style={{ ...LABEL, padding: `${SP.base} 0 4px`, borderBottom: `1px solid ${T.border}` }}>{d.label}</div>
                {d.rows.map((row) => <Entry key={row.key} row={row} />)}
              </div>
            ))}
            {hasMore && (
              <div style={{ textAlign: 'center', paddingTop: SP.base }}>
                <Button variant="ghost" onClick={loadMore}>Show older</Button>
              </div>
            )}
          </Card>
        </div>

        <Card icon={Users} title="Who used the hub" description={actor ? 'Click again to show everyone' : 'Click a person to see only their activity'} tone="indigo" bodyStyle={{ padding: '8px' }}>
          {people.length === 0
            ? <p style={{ fontSize: '13px', color: T.faint, padding: '8px' }}>No one {rangeLabel}.</p>
            : people.map((p) => (
              <PersonRow key={p.id} p={p} active={actor === p.id} onClick={() => setActor(actor === p.id ? '' : p.id)} />
            ))}
        </Card>
      </div>
    </div>
  );
};

export default Activity;
