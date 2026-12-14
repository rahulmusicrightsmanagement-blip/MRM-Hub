const express = require('express');
const mongoose = require('mongoose');
const ActivityLog = require('../models/ActivityLog');
const { auth } = require('../middleware/auth');
const { isActivityOwner, getActivityContext } = require('../utils/activityContext');
const { record, MODELS } = require('../utils/activityPlugin');

const router = express.Router();

/* The log is readable by the owner account(s) only — not by admins in
   general. Everyone else gets a plain 404, so the page's existence is not
   advertised. */
const ownerOnly = (req, res, next) => {
  if (!isActivityOwner(req.user)) return res.status(404).json({ message: 'Not found' });
  next();
};

/* Page → plain-English area. Order matters: longest prefix first. */
const PAGES = [
  ['/sales-pipeline', 'Sales Pipeline', 'Lead'],
  ['/onboarding', 'Onboarding', 'OnboardingEntry'],
  ['/members', 'Members', 'Member'],
  ['/society-reg', 'Society Reg.', 'SocietyRegistration'],
  ['/royalty', 'Music Works', 'Royalty'],
  ['/tracker', 'Tracker', null],
  ['/client-chat', 'Client Task', null],
  ['/analytics', 'Reports', null],
  ['/spoc-management', 'SPOC Management', null],
  ['/picklists', 'Picklists', null],
  ['/activity', 'Activity', null],
  ['/', 'Dashboard', null],
];

const pageOf = (path) => PAGES.find(([p]) => (p === '/' ? path === '/' : path === p || path.startsWith(`${p}/`))) || null;

const clean = (v, n = 200) => String(v ?? '').slice(0, n);

/* Same person, same thing, within this window → one view, not ten. */
const VIEW_DEDUPE_MS = 60 * 1000;

// POST /api/activity/view — the browser reports a page or record being opened
router.post('/view', auth, async (req, res) => {
  try {
    const path = clean(req.body.path || '/', 300);
    const page = pageOf(path.split('?')[0]);
    const kind = req.body.kind === 'export' ? 'export' : 'view';
    const area = clean(req.body.area) || (page ? page[1] : 'Other');
    let recordId = clean(req.body.recordId, 64);
    let recordName = clean(req.body.recordName);

    // /onboarding/:id and friends: resolve the record's name on the server
    const idMatch = path.match(/^\/[a-z-]+\/([a-f0-9]{24})/i);
    if (!recordId && idMatch) recordId = idMatch[1];
    if (recordId && !recordName && page && page[2] && mongoose.isValidObjectId(recordId)) {
      const meta = MODELS[page[2]];
      const doc = await mongoose.model(page[2]).findById(recordId).lean().catch(() => null);
      if (doc && meta) recordName = clean(meta.name(doc));
    }

    if (kind === 'view') {
      const recent = await ActivityLog.findOne({
        kind: 'view',
        'actor.id': String(req.user._id),
        path,
        recordId,
        createdAt: { $gte: new Date(Date.now() - VIEW_DEDUPE_MS) },
      }).select('_id').lean();
      if (recent) return res.json({ ok: true, deduped: true });
    }

    const detail = clean(req.body.detail);
    record({
      kind,
      area,
      path,
      recordId,
      recordName,
      summary: kind === 'export'
        ? `exported ${detail || 'a file'} from ${area}`
        : recordName ? `opened ${recordName} in ${area}` : `opened ${area}`,
    }, getActivityContext());
    res.json({ ok: true });
  } catch (err) {
    console.error('Activity view error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

const KIND_GROUPS = {
  changes: ['create', 'update', 'delete'],
  views: ['view', 'export'],
  logins: ['login', 'login_failed'],
};

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const buildFilter = (q, { withKind = true } = {}) => {
  const filter = {};
  const from = q.from ? new Date(q.from) : new Date(Date.now() - 24 * 60 * 60 * 1000);
  const to = q.to ? new Date(q.to) : new Date();
  filter.createdAt = { $gte: from, $lte: to };
  if (withKind && q.kind && KIND_GROUPS[q.kind]) filter.kind = { $in: KIND_GROUPS[q.kind] };
  if (q.actor) filter['actor.id'] = q.actor === 'system' ? '' : String(q.actor);
  if (q.area) filter.area = String(q.area);
  if (q.q) {
    const rx = new RegExp(escapeRegex(String(q.q).slice(0, 100)), 'i');
    filter.$or = [{ recordName: rx }, { summary: rx }, { 'actor.name': rx }, { 'changes.field': rx }, { 'changes.from': rx }, { 'changes.to': rx }];
  }
  return filter;
};

// GET /api/activity — the log, newest first
router.get('/', auth, ownerOnly, async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 300);
    const filter = buildFilter(req.query);
    if (req.query.before) filter.createdAt.$lt = new Date(req.query.before);

    const rows = await ActivityLog.find(filter).sort({ createdAt: -1, _id: -1 }).limit(limit + 1).lean();
    const hasMore = rows.length > limit;
    const items = rows.slice(0, limit).map(({ snapshot, ...r }) => ({ ...r, hasSnapshot: !!snapshot }));
    res.json({ items, hasMore });
  } catch (err) {
    console.error('Activity list error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/activity/summary — counts and "who was here" for the same window
router.get('/summary', auth, ownerOnly, async (req, res) => {
  try {
    const match = buildFilter(req.query, { withKind: false });
    const [kinds, people, areas] = await Promise.all([
      ActivityLog.aggregate([{ $match: match }, { $group: { _id: '$kind', n: { $sum: 1 } } }]),
      ActivityLog.aggregate([
        { $match: match },
        { $sort: { createdAt: -1 } },
        {
          $group: {
            _id: '$actor.id',
            name: { $first: '$actor.name' },
            email: { $first: '$actor.email' },
            lastSeen: { $first: '$createdAt' },
            lastArea: { $first: '$area' },
            views: { $sum: { $cond: [{ $in: ['$kind', KIND_GROUPS.views] }, 1, 0] } },
            changes: { $sum: { $cond: [{ $in: ['$kind', KIND_GROUPS.changes] }, 1, 0] } },
          },
        },
        { $sort: { lastSeen: -1 } },
      ]),
      ActivityLog.distinct('area', match),
    ]);
    const count = Object.fromEntries(kinds.map((k) => [k._id, k.n]));
    res.json({
      counts: {
        views: (count.view || 0) + (count.export || 0),
        changes: (count.create || 0) + (count.update || 0) + (count.delete || 0),
        logins: count.login || 0,
        failedLogins: count.login_failed || 0,
      },
      people: people.map((p) => ({ id: p._id || 'system', name: p.name || 'System', email: p.email, lastSeen: p.lastSeen, lastArea: p.lastArea, views: p.views, changes: p.changes })),
      areas: areas.filter(Boolean).sort(),
    });
  } catch (err) {
    console.error('Activity summary error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/activity/:id/snapshot — what a deleted record looked like
router.get('/:id/snapshot', auth, ownerOnly, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Not found' });
    const row = await ActivityLog.findById(req.params.id).select('snapshot recordName area').lean();
    if (!row || !row.snapshot) return res.status(404).json({ message: 'Not found' });
    res.json(row);
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
