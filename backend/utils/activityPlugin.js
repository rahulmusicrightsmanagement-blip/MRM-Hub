/**
 * Activity log — a global Mongoose plugin that records every create, edit and
 * delete with a plain-English, field-by-field before → after.
 *
 * It sits on the models rather than on the routes on purpose: there are ~110
 * write sites across 13 route files plus side-effect syncs (a member rename
 * fans out to five collections), and a hook here sees all of them, including
 * ones added later. Writes made outside a request (the cron jobs) are recorded
 * as "System".
 *
 * Logging must never break the app: every step is wrapped and failures only
 * reach the console.
 */
const mongoose = require('mongoose');
const { getActivityContext } = require('./activityContext');

/* Only these models are logged. Notifications are excluded (they are a side
   effect of something already logged), and so is the log itself. */
const MODELS = {
  Lead: { area: 'Sales Pipeline', noun: 'lead', name: (d) => d.name },
  OnboardingEntry: { area: 'Onboarding', noun: 'onboarding', name: (d) => d.name },
  Member: { area: 'Members', noun: 'member', name: (d) => d.name },
  SocietyRegistration: { area: 'Society Reg.', noun: 'society registration', name: (d) => d.name },
  Royalty: { area: 'Music Works', noun: 'music works client', name: (d) => d.clientName },
  Task: { area: 'Tracker', noun: 'task', name: (d) => d.title },
  ClientMessage: { area: 'Client Task', noun: 'client task', name: (d) => [d.clientName, d.subject || d.title].filter(Boolean).join(' — ') },
  User: { area: 'SPOC Management', noun: 'user', name: (d) => d.name || d.email },
  Picklist: { area: 'Picklists', noun: 'picklist item', name: (d) => (d.category ? `${d.label} (${d.category})` : d.label) },
  BackupConfig: { area: 'Backups', noun: 'backup settings', name: () => 'Google Drive backup' },
};

/* Never written into the log. The values of these are replaced by "(changed)". */
const SECRET_KEYS = new Set(['password', 'totpSecret']);
/* Bookkeeping that would only be noise in a change list. */
const IGNORED_KEYS = new Set(['_id', 'id', '__v', 'createdAt', 'updatedAt']);
/* Path segments that are structure, not meaning: "societies.IPRS.steps.loginId"
   reads as "IPRS › Login ID". */
const SILENT_SEGMENTS = new Set(['societies', 'steps', 'months', 'years', 'assignees', 'stages', 'data']);
/* URLs and Drive ids change alongside a file name, which is the part people read. */
const NOISE_KEY = /(url|gdrivefileid|fileid)$/i;
const OBJECT_ID = /^[a-f0-9]{24}$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

const MAX_DOCS = 200;      // per bulk query; beyond this only a count is recorded
const MAX_CHANGES = 80;    // per entry
const MAX_VALUE = 500;     // characters per value

const WORD_FIXES = { Id: 'ID', Url: 'URL', Noc: 'NOC', Cae: 'CAE', Kyc: 'KYC', Pan: 'PAN', Tvbgm: 'TV BGM', Bgm: 'BGM', Ipi: 'IPI', Spoc: 'SPOC', Gdrive: 'Drive', Na: 'N/A' };

const humanKey = (key) => String(key)
  .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
  .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
  .replace(/[_-]+/g, ' ')
  .split(' ')
  .filter(Boolean)
  .map((w) => {
    const cap = w.charAt(0).toUpperCase() + w.slice(1);
    return WORD_FIXES[cap] || cap;
  })
  .join(' ');

const fmtDate = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const opts = { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' };
  const midnightUtc = d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0;
  return midnightUtc
    ? d.toLocaleDateString('en-GB', { ...opts, timeZone: 'UTC' })
    : d.toLocaleString('en-GB', { ...opts, hour: '2-digit', minute: '2-digit', hour12: true });
};

const fmt = (v) => {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (v === 'NA') return 'N/A';
  if (typeof v === 'string' && ISO_DATE.test(v)) return fmtDate(v);
  if (Array.isArray(v)) return v.map(fmt).filter(Boolean).join(', ');
  if (typeof v === 'object') return describe(v);
  const s = String(v);
  return s.length > MAX_VALUE ? `${s.slice(0, MAX_VALUE)}…` : s;
};

/** One line for a whole sub-record: its most human field. */
function describe(obj) {
  if (!obj || typeof obj !== 'object') return fmt(obj);
  for (const k of ['text', 'label', 'name', 'title', 'fileName', 'docType', 'year']) {
    if (obj[k] !== undefined && obj[k] !== '') return fmt(obj[k]);
  }
  const s = JSON.stringify(obj);
  return s.length > 120 ? `${s.slice(0, 120)}…` : s;
}

const elementKey = (el, i) => {
  if (!el || typeof el !== 'object') return `#${i}`;
  for (const k of ['_id', 'year', 'docType', 'key']) if (el[k] !== undefined) return `${k}:${el[k]}`;
  return `#${i}`;
};

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isSecret = (key) => SECRET_KEYS.has(key);

/** Recursively compare two plain (JSON-safe) values and push readable changes. */
function diff(before, after, segs, out) {
  if (out.length >= MAX_CHANGES) return;
  const key = segs[segs.length - 1];
  const label = () => segs.filter((s) => !SILENT_SEGMENTS.has(s)).map(humanKey).join(' › ') || 'Record';

  if (key && isSecret(key)) {
    if (JSON.stringify(before ?? '') !== JSON.stringify(after ?? '')) out.push({ field: label(), from: before ? '(hidden)' : '', to: after ? '(changed)' : '' });
    return;
  }

  if (isPlainObject(before) || isPlainObject(after)) {
    const b = isPlainObject(before) ? before : {};
    const a = isPlainObject(after) ? after : {};
    for (const k of new Set([...Object.keys(b), ...Object.keys(a)])) {
      if (IGNORED_KEYS.has(k) || NOISE_KEY.test(k)) continue;
      diff(b[k], a[k], [...segs, k], out);
    }
    return;
  }

  if (Array.isArray(before) || Array.isArray(after)) {
    const b = Array.isArray(before) ? before : [];
    const a = Array.isArray(after) ? after : [];
    const objects = [...b, ...a].some((x) => x && typeof x === 'object');
    if (!objects) {
      if (fmt(b) !== fmt(a)) out.push({ field: label(), from: fmt(b), to: fmt(a) });
      return;
    }
    const bm = new Map(b.map((el, i) => [elementKey(el, i), el]));
    const am = new Map(a.map((el, i) => [elementKey(el, i), el]));
    for (const [k, el] of am) {
      if (bm.has(k)) diff(bm.get(k), el, [...segs, describe(el)], out);
      else out.push({ field: `${label()} (added)`, from: '', to: describe(el) });
    }
    for (const [k, el] of bm) {
      if (!am.has(k)) out.push({ field: `${label()} (removed)`, from: describe(el), to: '' });
    }
    return;
  }

  const f = fmt(before);
  const t = fmt(after);
  if (f === t) return;
  if (OBJECT_ID.test(f) || OBJECT_ID.test(t)) return; // a link to another record changed; unreadable
  out.push({ field: label(), from: f, to: t });
}

const plain = (v) => {
  try { return JSON.parse(JSON.stringify(v ?? null)); } catch { return null; }
};

const stripSecrets = (obj) => {
  if (!isPlainObject(obj)) return obj;
  const copy = { ...obj };
  for (const k of SECRET_KEYS) delete copy[k];
  return copy;
};

const deviceOf = (ua = '') => {
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  return [browser, os].filter(Boolean).join(' on ');
};

/** Write one entry. Never awaited by the caller, never throws. */
function record(entry, ctx) {
  try {
    const ActivityLog = mongoose.model('ActivityLog');
    const actor = ctx?.user || { id: '', name: 'System', email: '' };
    ActivityLog.create({
      ...entry,
      actor,
      requestId: ctx?.requestId || '',
      ip: ctx?.ip || '',
      device: deviceOf(ctx?.userAgent || ''),
    }).catch((err) => console.error('[activity] write failed:', err.message));
  } catch (err) {
    console.error('[activity] record failed:', err.message);
  }
}

const nameOf = (meta, doc) => {
  try { return String(meta.name(doc || {}) || '').slice(0, 200); } catch { return ''; }
};

function logChange(kind, meta, modelName, before, after, ctx) {
  const doc = after || before || {};
  const recordName = nameOf(meta, doc);
  const entry = {
    kind,
    area: meta.area,
    model: modelName,
    recordId: doc._id ? String(doc._id) : '',
    recordName,
  };
  if (kind === 'update') {
    const changes = [];
    diff(plain(before), plain(after), [], changes);
    if (!changes.length) return; // saved, but nothing a person would call a change
    entry.changes = changes;
    entry.summary = `edited ${meta.noun} ${recordName}`.trim();
  } else if (kind === 'create') {
    entry.summary = `added ${meta.noun} ${recordName}`.trim();
  } else {
    entry.summary = `deleted ${meta.noun} ${recordName}`.trim();
    // Keep what was deleted, so it can be put back by hand if it was a mistake.
    entry.snapshot = stripSecrets(plain(before));
  }
  record(entry, ctx);
}

const UPDATE_OPS = ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace'];
const DELETE_OPS = ['deleteOne', 'deleteMany', 'findOneAndDelete'];

function activityPlugin(schema) {
  /* ── document.save() — covers .create() too ── */
  schema.pre('save', async function () {
    try {
      if (this.$isSubdocument) return;
      const modelName = this.constructor?.modelName;
      if (!MODELS[modelName]) return;
      const ctx = getActivityContext();
      let before = null;
      if (!this.isNew) before = await this.constructor.findById(this._id).lean();
      this.$locals.activity = { isNew: this.isNew, before, ctx };
    } catch (err) {
      console.error('[activity] pre-save failed:', err.message);
    }
  });

  schema.post('save', function (doc) {
    try {
      const a = doc.$locals?.activity;
      if (!a) return;
      delete doc.$locals.activity;
      const modelName = doc.constructor.modelName;
      const after = doc.toObject({ flattenMaps: true, depopulate: true, transform: false, virtuals: false, getters: false });
      logChange(a.isNew ? 'create' : 'update', MODELS[modelName], modelName, a.before, after, a.ctx);
    } catch (err) {
      console.error('[activity] post-save failed:', err.message);
    }
  });

  /* ── Model.updateOne / updateMany / findByIdAndUpdate … ── */
  schema.pre(UPDATE_OPS, { document: false, query: true }, async function () {
    try {
      const modelName = this.model?.modelName;
      if (!MODELS[modelName]) return;
      const docs = await this.model.find(this.getFilter()).limit(MAX_DOCS + 1).lean();
      this._activity = { docs, ctx: getActivityContext() };
    } catch (err) {
      console.error('[activity] pre-update failed:', err.message);
    }
  });

  schema.post(UPDATE_OPS, { document: false, query: true }, function () {
    const a = this._activity;
    if (!a || !a.docs.length) return;
    const Model = this.model;
    const modelName = Model.modelName;
    const meta = MODELS[modelName];
    (async () => {
      if (a.docs.length > MAX_DOCS) {
        record({ kind: 'update', area: meta.area, model: modelName, summary: `edited more than ${MAX_DOCS} ${meta.noun} records at once` }, a.ctx);
        return;
      }
      const after = await Model.find({ _id: { $in: a.docs.map((d) => d._id) } }).lean();
      const byId = new Map(after.map((d) => [String(d._id), d]));
      for (const before of a.docs) {
        const now = byId.get(String(before._id));
        if (now) logChange('update', meta, modelName, before, now, a.ctx);
      }
    })().catch((err) => console.error('[activity] post-update failed:', err.message));
  });

  /* ── deletes: capture the record first, since afterwards it is gone ── */
  schema.pre(DELETE_OPS, { document: false, query: true }, async function () {
    try {
      const modelName = this.model?.modelName;
      if (!MODELS[modelName]) return;
      const docs = await this.model.find(this.getFilter()).limit(MAX_DOCS + 1).lean();
      this._activity = { docs, ctx: getActivityContext() };
    } catch (err) {
      console.error('[activity] pre-delete failed:', err.message);
    }
  });

  schema.post(DELETE_OPS, { document: false, query: true }, function () {
    const a = this._activity;
    if (!a || !a.docs.length) return;
    const modelName = this.model.modelName;
    const meta = MODELS[modelName];
    if (a.docs.length > MAX_DOCS) {
      record({ kind: 'delete', area: meta.area, model: modelName, summary: `deleted more than ${MAX_DOCS} ${meta.noun} records at once` }, a.ctx);
      return;
    }
    for (const before of a.docs) logChange('delete', meta, modelName, before, null, a.ctx);
  });

  /* ── Model.insertMany ── */
  schema.post('insertMany', function (docs) {
    try {
      const modelName = this.modelName;
      const meta = MODELS[modelName];
      if (!meta || !Array.isArray(docs)) return;
      const ctx = getActivityContext();
      for (const d of docs.slice(0, MAX_DOCS)) logChange('create', meta, modelName, null, plain(d), ctx);
    } catch (err) {
      console.error('[activity] post-insertMany failed:', err.message);
    }
  });
}

module.exports = activityPlugin;
module.exports.record = record;
module.exports.deviceOf = deviceOf;
module.exports.MODELS = MODELS;
module.exports._test = { diff, humanKey, fmt };
