const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
require('dotenv').config();

// Strip internal Mongoose fields (__v, updatedAt) from all JSON responses
const stripInternals = require('./utils/mongoSanitize');
mongoose.plugin(stripInternals);

// Activity log: records every create / edit / delete with who did it. Must be
// registered before any model is compiled, i.e. before the routes are required.
mongoose.plugin(require('./utils/activityPlugin'));
require('./models/ActivityLog');
const { activityContext } = require('./utils/activityContext');

const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const memberRoutes = require('./routes/members');
const royaltyRoutes = require('./routes/royalty');
const societyRegRoutes = require('./routes/societyregs');
const leadRoutes = require('./routes/leads');
const onboardingRoutes = require('./routes/onboarding');
const dashboardRoutes = require('./routes/dashboard');
const analyticsRoutes = require('./routes/analytics');
const taskRoutes = require('./routes/tasks');
const notificationRoutes = require('./routes/notifications');
const picklistRoutes = require('./routes/picklists');
const clientMessageRoutes = require('./routes/clientMessages');
const activityRoutes = require('./routes/activity');
const { startTaskEmailCron } = require('./utils/taskEmailCron');
const { startBackupCron } = require('./utils/backupCron');
const { verifyConfiguredFolders } = require('./utils/gdrive');

const app = express();

const allowedOrigins = [
  'http://localhost:5173',
  'http://localhost:3000',
  process.env.FRONTEND_URL,
]
  .filter(Boolean)
  .map((origin) => origin.trim().replace(/\/+$/, ''));

// Security headers
app.use(helmet({
  frameguard: { action: 'deny' },
  hsts: {
    maxAge: 31536000,
    includeSubDomains: true,
    preload: true,
  },
  noSniff: true,
  xPermittedCrossDomainPolicies: { permittedPolicies: 'none' },
}));

// Force HTTPS in production
if (process.env.NODE_ENV === 'production') {
  app.use((req, res, next) => {
    if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
      return next();
    }
    res.redirect(301, `https://${req.headers.host}${req.url}`);
  });
}

// CORS (must be before rate limiting so preflight OPTIONS requests get correct headers)
app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    const normalizedOrigin = origin.trim().replace(/\/+$/, '');
    if (allowedOrigins.includes(normalizedOrigin)) return callback(null, true);
    return callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
}));

// Gzip compression
app.use(compression());

// Rate limiting — 20 concurrent users, possibly behind shared office IP
app.use('/api/auth', rateLimit({ windowMs: 15 * 60 * 1000, max: 300, standardHeaders: true, legacyHeaders: false, message: { message: 'Too many requests. Please wait a moment and try again.' } }));
app.use('/api/', rateLimit({ windowMs: 15 * 60 * 1000, max: 3000, standardHeaders: true, legacyHeaders: false, message: { message: 'Too many requests. Please wait a moment and try again.' } }));

// Body parser
app.use(express.json());

// Opens the per-request store the activity log reads "who" from (after body parsing — see activityContext.js)
app.use('/api/', activityContext);

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/members', memberRoutes);
app.use('/api/royalty', royaltyRoutes);
app.use('/api/societyregs', societyRegRoutes);
app.use('/api/leads', leadRoutes);
app.use('/api/onboarding', onboardingRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/tasks', taskRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/picklists', picklistRoutes);
app.use('/api/client-messages', clientMessageRoutes);
app.use('/api/activity', activityRoutes);

// Health check
app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

// Connect to MongoDB and start
const PORT = process.env.PORT || 5000;

mongoose
  .connect(process.env.MONGO_URI)
  .then(() => {
    console.log('Connected to MongoDB');
    startTaskEmailCron();
    startBackupCron();
    verifyConfiguredFolders().catch((err) => console.error('[gdrive] folder health-check error:', err.message));
    app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
  })
  .catch((err) => {
    console.error('MongoDB connection error:', err.message);
    process.exit(1);
  });
