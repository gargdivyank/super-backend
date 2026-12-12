const crypto = require('crypto');
const express = require('express');
const { body, validationResult } = require('express-validator');
const User = require('../models/User');
const { protect, authorize } = require('../middleware/auth');
const asyncHandler = require('../utils/asyncHandler');
const { resolveUserPermissions } = require('../constants/permissions');
const { sendPasswordResetEmail, sendPasswordChangedEmail } = require('../utils/email');
const {
  hashResetToken,
  isUserEligibleForPasswordReset,
  sanitizeUser,
  findUserById,
  findUserByIdWithPassword,
  findUserByEmail,
  updateUserDetailsById,
  findUserForPasswordReset,
  savePasswordResetToken,
  clearPasswordResetToken,
  findUserByValidResetToken,
  completePasswordReset,
} = require('../repositories/userRepository');

const RESET_TOKEN_TTL_MINUTES = 15;
const RESET_COOLDOWN_MS = 60 * 1000;
const RESET_WINDOW_MS = 60 * 60 * 1000;
const RESET_MAX_PER_HOUR = 5;
const STRONG_PASSWORD_REGEX = /^(?=.*[A-Z])(?=.*\d).{8,}$/;
const RESET_SENT_MESSAGE = 'Password reset link has been sent to your email address.';

function resolveFrontendBaseUrl() {
  const configured = process.env.FRONTEND_URL?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
  // return isProd ? 'https://super-frontend-ivory.vercel.app' : 'http://localhost:3000';
  return isProd ? process.env.FRONTEND_PRODUCTION_URL : process.env.FRONTEND_LOCAL_URL;
}

function createIpRateLimiter({ windowMs, max }) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    if (hits.size > 500) {
      for (const [k, v] of hits.entries()) {
        if (v.resetAt <= now) hits.delete(k);
      }
    }
    const forwarded = req.headers['x-forwarded-for'];
    const ip =
      (typeof forwarded === 'string' && forwarded.split(',')[0].trim()) ||
      req.ip ||
      'unknown';
    const entry = hits.get(ip);
    if (!entry || entry.resetAt <= now) {
      hits.set(ip, { count: 1, resetAt: now + windowMs });
      return next();
    }
    if (entry.count >= max) {
      return res.status(429).json({
        success: false,
        message: 'Too many requests. Please wait a few minutes and try again.',
      });
    }
    entry.count += 1;
    next();
  };
}

const forgotPasswordIpLimiter = createIpRateLimiter({ windowMs: 15 * 60 * 1000, max: 20 });
const resetPasswordIpLimiter = createIpRateLimiter({ windowMs: 15 * 60 * 1000, max: 30 });

const router = express.Router();

// @desc    Register user
// @route   POST /api/auth/register
// @access  Public
router.post('/register', [
  body('name').trim().isLength({ min: 2 }).withMessage('Name must be at least 2 characters'),
  body('email').isEmail().normalizeEmail().withMessage('Please provide a valid email'),
  body('password').isLength({ min: 6 }).withMessage('Password must be at least 6 characters'),
  body('companyName').trim().isLength({ min: 2 }).withMessage('Company name must be at least 2 characters'),
  body('phone').trim().isLength({ min: 7 }).withMessage('Please provide a valid phone number'),
], asyncHandler(async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      success: false,
      errors: errors.array()
    });
  }

  const { name, email, password, companyName, phone } = req.body;

  // Check if user already exists
  const existingUser = await User.findOne({ email });
  if (existingUser) {
    return res.status(400).json({
      success: false,
      message: 'User already exists with this email'
    });
  }

  // Create user
  const user = await User.create({
    name,
    email,
    password,
    companyName,
    phone,
    role: 'sub_admin',
    status: 'pending'
  });

  // Create token
  const token = user.getSignedJwtToken();

  res.status(201).json({
    success: true,
    message: 'Registration successful. Waiting for super admin approval.',
    token,
    user: {
      id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      status: user.status,
      companyName: user.companyName,
      phone: user.phone,
      permissions: resolveUserPermissions(user)
    }
  });
}));

// @desc    Login user
// @route   POST /api/auth/login
// @access  Public
router.post('/login', [
  body('email').isEmail().normalizeEmail().withMessage('Please provide a valid email'),
  body('password').exists().withMessage('Please provide a password')
], asyncHandler(async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      success: false,
      errors: errors.array()
    });
  }

  const { email, password } = req.body;

  // Check for user
  const user = await User.findOne({ email }).select('+password');
  if (!user) {
    return res.status(401).json({
      success: false,
      message: 'Invalid credentials'
    });
  }

  // Check if password matches
  const isMatch = await user.matchPassword(password);
  if (!isMatch) {
    return res.status(401).json({
      success: false,
      message: 'Invalid credentials'
    });
  }

  // Check if user is approved (for sub admins) or active (for super admins)
  if (user.role === 'sub_admin' && user.status !== 'approved') {
    return res.status(403).json({
      success: false,
      message: 'Your account is pending approval or has been rejected'
    });
  }

  if (user.role === 'super_admin' && ['inactive', 'rejected'].includes(user.status)) {
    return res.status(403).json({
      success: false,
      message: 'Your Super Admin account has been deactivated'
    });
  }

  // Create token
  const token = user.getSignedJwtToken();

  res.status(200).json({
    success: true,
    message: 'Login successful',
    token,
    user: {
      id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      status: user.status,
      companyName: user.companyName,
      permissions: resolveUserPermissions(user)
    }
  });
}));

// @desc    Get current logged in user
// @route   GET /api/auth/me
// @access  Private
router.get('/me', protect, asyncHandler(async (req, res) => {
  const user = await findUserById(req.user.id);
  const payload = sanitizeUser(user);

  res.status(200).json({
    success: true,
    data: payload
  });
}));

// @desc    Update user details
// @route   PUT /api/auth/updatedetails
// @access  Private
router.put('/updatedetails', protect, [
  body('name').optional().trim().isLength({ min: 2 }).withMessage('Name must be at least 2 characters'),
  body('companyName').optional().trim().isLength({ min: 2 }).withMessage('Company name must be at least 2 characters')
], asyncHandler(async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      success: false,
      errors: errors.array()
    });
  }

  const fieldsToUpdate = {
    name: req.body.name,
    companyName: req.body.companyName
  };

  // Remove undefined fields
  Object.keys(fieldsToUpdate).forEach(key => 
    fieldsToUpdate[key] === undefined && delete fieldsToUpdate[key]
  );

  const user = await updateUserDetailsById(req.user.id, fieldsToUpdate);

  res.status(200).json({
    success: true,
    data: sanitizeUser(user)
  });
}));

// @desc    Update email (requires current password verification)
// @route   PUT /api/auth/updateemail
// @access  Private
router.put('/updateemail', protect, [
  body('currentPassword').notEmpty().withMessage('Please provide current password'),
  body('newEmail').isEmail().normalizeEmail().withMessage('Please provide a valid email')
], asyncHandler(async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      success: false,
      errors: errors.array()
    });
  }

  const { currentPassword, newEmail } = req.body;
  const user = await findUserByIdWithPassword(req.user.id);

  if (!user) {
    return res.status(404).json({
      success: false,
      message: 'User not found'
    });
  }

  if (!(await user.matchPassword(currentPassword))) {
    return res.status(401).json({
      success: false,
      message: 'Current password is incorrect'
    });
  }

  if (user.email === newEmail) {
    return res.status(400).json({
      success: false,
      message: 'New email must be different from your current email'
    });
  }

  const existingUser = await findUserByEmail(newEmail);
  if (existingUser) {
    return res.status(400).json({
      success: false,
      message: 'User already exists with this email'
    });
  }

  user.email = newEmail;
  user.updatedAt = new Date();
  await user.save();

  const token = user.getSignedJwtToken();

  res.status(200).json({
    success: true,
    message: 'Email updated successfully',
    token,
    data: sanitizeUser(user)
  });
}));

// @desc    Update password
// @route   PUT /api/auth/updatepassword
// @access  Private
router.put('/updatepassword', protect, [
  body('currentPassword').notEmpty().withMessage('Please provide current password'),
  body('newPassword').isLength({ min: 6 }).withMessage('New password must be at least 6 characters')
], asyncHandler(async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      success: false,
      errors: errors.array()
    });
  }

  const user = await findUserByIdWithPassword(req.user.id);

  if (!user) {
    return res.status(404).json({
      success: false,
      message: 'User not found'
    });
  }

  // Check current password
  if (!(await user.matchPassword(req.body.currentPassword))) {
    return res.status(401).json({
      success: false,
      message: 'Current password is incorrect'
    });
  }

  user.password = req.body.newPassword;
  user.tokenVersion = (user.tokenVersion || 0) + 1;
  user.passwordChangedAt = new Date();
  user.updatedAt = new Date();
  await user.save();

  const token = user.getSignedJwtToken();

  res.status(200).json({
    success: true,
    message: 'Password updated successfully',
    token
  });
}));

// @desc    Request password reset link (Super Admin, Sub Admin, Users - approved only)
// @route   POST /api/auth/forgot-password
// @access  Public
router.post('/forgot-password', forgotPasswordIpLimiter, [
  body('email').isEmail().normalizeEmail().withMessage('Please provide a valid email')
], asyncHandler(async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      success: false,
      errors: errors.array()
    });
  }

  const { email } = req.body;
  const user = await findUserForPasswordReset(email);

  if (!user) {
    return res.status(404).json({
      success: false,
      code: 'EMAIL_NOT_FOUND',
      message: 'This email is not registered in our system. Kindly register or check the email address.'
    });
  }

  if (!isUserEligibleForPasswordReset(user)) {
    const isPending = user.role === 'sub_admin' && user.status === 'pending';
    return res.status(403).json({
      success: false,
      code: 'ACCOUNT_NOT_ELIGIBLE',
      message: isPending
        ? 'Your account is still pending approval. Only approved users can reset their password.'
        : 'Your account is inactive or rejected. Please contact your system administrator.'
    });
  }

  const now = new Date();
  const nowMs = now.getTime();
  const lastRequestedMs = user.resetLastRequestedAt
    ? new Date(user.resetLastRequestedAt).getTime()
    : 0;

  if (lastRequestedMs && nowMs - lastRequestedMs < RESET_COOLDOWN_MS) {
    const retryAfterSeconds = Math.ceil((RESET_COOLDOWN_MS - (nowMs - lastRequestedMs)) / 1000);
    return res.status(429).json({
      success: false,
      retryAfterSeconds,
      message: `Please wait ${retryAfterSeconds} seconds before requesting another reset link.`
    });
  }

  const windowStartMs = user.resetRequestWindowStart
    ? new Date(user.resetRequestWindowStart).getTime()
    : 0;
  const inSameWindow = windowStartMs && nowMs - windowStartMs < RESET_WINDOW_MS;
  const currentCount = inSameWindow ? (user.resetRequestCount || 0) : 0;

  if (currentCount >= RESET_MAX_PER_HOUR) {
    return res.status(429).json({
      success: false,
      message: 'Too many password reset requests for this account. Please try again later.'
    });
  }

  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashResetToken(rawToken);
  const expiresAt = new Date(nowMs + RESET_TOKEN_TTL_MINUTES * 60 * 1000);
  const windowStart = inSameWindow ? user.resetRequestWindowStart : now;

  await savePasswordResetToken(user, {
    tokenHash,
    expiresAt,
    now,
    windowStart,
    count: currentCount + 1,
  });

  const resetUrl = `${resolveFrontendBaseUrl()}/reset-password?token=${rawToken}`;

  try {
    await sendPasswordResetEmail({
      to: user.email,
      name: user.name,
      resetUrl,
      expiresInMinutes: RESET_TOKEN_TTL_MINUTES,
    });
  } catch (err) {
    console.error('Failed to dispatch password reset email:', err.message || err);
    await clearPasswordResetToken(user).catch(() => {});
    return res.status(500).json({
      success: false,
      message: 'Unable to send reset email right now. Please try again later.'
    });
  }

  res.status(200).json({
    success: true,
    message: RESET_SENT_MESSAGE
  });
}));

// @desc    Validate password reset token before rendering form
// @route   GET /api/auth/reset-password/validate
// @access  Public
router.get('/reset-password/validate', resetPasswordIpLimiter, asyncHandler(async (req, res) => {
  const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
  if (!/^[a-f0-9]{64}$/i.test(token)) {
    return res.status(400).json({
      success: false,
      valid: false,
      message: 'Invalid or expired password reset link'
    });
  }

  const user = await findUserByValidResetToken(hashResetToken(token));
  if (!user || !isUserEligibleForPasswordReset(user)) {
    return res.status(400).json({
      success: false,
      valid: false,
      message: 'Invalid or expired password reset link'
    });
  }

  res.status(200).json({
    success: true,
    valid: true
  });
}));

// @desc    Reset password with one-time email token
// @route   POST /api/auth/reset-password
// @access  Public
router.post('/reset-password', resetPasswordIpLimiter, [
  body('token').trim().notEmpty().withMessage('Reset token is required'),
  body('newPassword')
    .matches(STRONG_PASSWORD_REGEX)
    .withMessage('Password must be at least 8 characters with at least 1 uppercase letter and 1 number')
], asyncHandler(async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      success: false,
      errors: errors.array()
    });
  }

  const { token, newPassword } = req.body;
  if (!/^[a-f0-9]{64}$/i.test(token.trim())) {
    return res.status(400).json({
      success: false,
      message: 'Invalid or expired password reset link'
    });
  }

  const user = await findUserByValidResetToken(hashResetToken(token.trim()));
  if (!user || !isUserEligibleForPasswordReset(user)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid or expired password reset link'
    });
  }

  await completePasswordReset(user, newPassword);

  sendPasswordChangedEmail({ to: user.email, name: user.name }).catch((err) => {
    console.error('Failed to send password changed alert email:', err.message || err);
  });

  res.status(200).json({
    success: true,
    message: 'Password reset successful. Please sign in with your new password.'
  });
}));

module.exports = router;