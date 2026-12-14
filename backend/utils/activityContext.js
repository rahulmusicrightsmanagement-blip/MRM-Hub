/**
 * Who is doing this? — request context for the activity log.
 *
 * Mongoose hooks have no access to `req`, so the person behind a database write
 * travels in an AsyncLocalStorage store opened once per request. `auth` fills in
 * `user` when it has verified the token; anything that writes with no store at
 * all (the cron jobs) is recorded as "System".
 */
const { AsyncLocalStorage } = require('async_hooks');
const crypto = require('crypto');

const als = new AsyncLocalStorage();

/** The emails allowed to read the activity log. Override with ACTIVITY_OWNER_EMAILS (comma separated). */
const OWNER_EMAILS = (process.env.ACTIVITY_OWNER_EMAILS || 'rahuljadhav0417@gmail.com')
  .split(',')
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean);

const isActivityOwner = (user) => !!user && OWNER_EMAILS.includes(String(user.email || '').toLowerCase());

const clientIp = (req) => String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();

/* Must be mounted AFTER express.json(): body parsing resolves on stream events
   that were scheduled outside this store, and would otherwise drop it. */
const activityContext = (req, res, next) => {
  const store = {
    requestId: crypto.randomUUID(),
    ip: clientIp(req),
    userAgent: String(req.headers['user-agent'] || '').slice(0, 300),
    user: null,
  };
  als.run(store, () => next());
};

const getActivityContext = () => als.getStore() || null;

const setActivityUser = (user) => {
  const store = als.getStore();
  if (store && user) store.user = { id: String(user._id), name: user.name || '', email: user.email || '' };
};

/**
 * Multer, like body parsing, calls `next` from a stream event and loses the
 * store. Wrapping its middleware puts the store back before the route runs.
 */
const keepContext = (mw) => (req, res, next) => {
  const store = als.getStore();
  mw(req, res, (err) => (store ? als.run(store, () => next(err)) : next(err)));
};

module.exports = { activityContext, getActivityContext, setActivityUser, keepContext, isActivityOwner, clientIp, OWNER_EMAILS };
