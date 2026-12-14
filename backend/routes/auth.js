const express = require('express');
const jwt = require('jsonwebtoken');
const speakeasy = require('speakeasy');
const User = require('../models/User');
const { auth } = require('../middleware/auth');
const { getActivityContext, isActivityOwner } = require('../utils/activityContext');
const { record } = require('../utils/activityPlugin');

/* The user as the frontend sees it, plus whether they may open the activity log. */
const publicUser = (user) => ({ ...user.toJSON(), canViewActivity: isActivityOwner(user) });

/* Sign-ins go in the activity log. A failed one is recorded against the account
   it tried, or against the typed email when there is no such account. */
const logSignIn = (ok, email, user, reason) => {
  const ctx = getActivityContext();
  record({
    kind: ok ? 'login' : 'login_failed',
    area: 'Sign in',
    summary: ok ? 'signed in' : `failed to sign in (${reason})`,
    meta: ok ? undefined : { email: String(email || '').slice(0, 200), reason },
  }, {
    ...ctx,
    user: { id: user ? String(user._id) : '', name: user ? user.name : 'Unknown person', email: user ? user.email : String(email || '').slice(0, 200) },
  });
};

const router = express.Router();

// POST /api/auth/login
// Step 1: email + password → if TOTP enabled, returns { requireOtp: true }
// Step 2: email + password + otp → returns token
router.post('/login', async (req, res) => {
  try {
    const { email, password, otp } = req.body;
    if (!email || !password) {
      return res.status(400).json({ message: 'Email and password are required' });
    }

    const user = await User.findOne({ email: email.toLowerCase().trim() });
    if (!user) {
      logSignIn(false, email, null, 'no such account');
      return res.status(401).json({ message: 'Invalid email or password' });
    }

    if (!user.isActive) {
      logSignIn(false, email, user, 'account deactivated');
      return res.status(403).json({ message: 'Account deactivated. Contact admin.' });
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      logSignIn(false, email, user, 'wrong password');
      return res.status(401).json({ message: 'Invalid email or password' });
    }

    // If user has TOTP enabled, require OTP
    if (user.totpSecret) {
      if (!otp) {
        return res.status(200).json({ requireOtp: true });
      }

      const isValid = speakeasy.totp.verify({
        secret: user.totpSecret,
        encoding: 'base32',
        token: otp.toString().trim(),
        window: 2, // allow 60s drift
      });

      if (!isValid) {
        logSignIn(false, email, user, 'wrong authenticator code');
        return res.status(401).json({ message: 'Invalid OTP. Please check your authenticator app.' });
      }
    }

    const token = jwt.sign(
      { id: user._id, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: '7d' }
    );

    logSignIn(true, email, user);

    res.json({
      token,
      user: publicUser(user),
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/auth/me  — get current user profile
router.get('/me', auth, async (req, res) => {
  try {
    res.json({ user: publicUser(req.user) });
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
