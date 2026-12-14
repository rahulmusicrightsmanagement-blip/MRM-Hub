const mongoose = require('mongoose');

/* Entries older than this are deleted by MongoDB itself (TTL index). */
const RETENTION_DAYS = Number(process.env.ACTIVITY_RETENTION_DAYS) || 180;

const changeSchema = new mongoose.Schema({
  field: { type: String, default: '' },
  from: { type: String, default: '' },
  to: { type: String, default: '' },
}, { _id: false });

const activityLogSchema = new mongoose.Schema(
  {
    // view | create | update | delete | login | login_failed | export
    kind: { type: String, required: true },
    actor: {
      id: { type: String, default: '' },
      name: { type: String, default: 'System' },
      email: { type: String, default: '' },
    },
    area: { type: String, default: '' },          // "Society Reg.", "Music Works" …
    model: { type: String, default: '' },
    recordId: { type: String, default: '' },
    recordName: { type: String, default: '' },
    summary: { type: String, default: '' },       // plain-English, without the actor
    changes: { type: [changeSchema], default: [] },
    snapshot: { type: mongoose.Schema.Types.Mixed, default: undefined }, // the record as it was, on delete
    meta: { type: mongoose.Schema.Types.Mixed, default: undefined },     // extra detail, e.g. a failed login's email
    path: { type: String, default: '' },          // page path, for views
    requestId: { type: String, default: '' },     // groups the side effects of one click
    ip: { type: String, default: '' },
    device: { type: String, default: '' },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: 'activity_logs' }
);

activityLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: RETENTION_DAYS * 24 * 60 * 60 });
activityLogSchema.index({ 'actor.id': 1, createdAt: -1 });
activityLogSchema.index({ kind: 1, createdAt: -1 });
activityLogSchema.index({ area: 1, createdAt: -1 });

module.exports = mongoose.model('ActivityLog', activityLogSchema);
module.exports.RETENTION_DAYS = RETENTION_DAYS;
