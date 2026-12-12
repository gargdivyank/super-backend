const crypto = require('crypto');
const User = require('../models/User');
const { resolveUserPermissions } = require('../constants/permissions');

function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

function hashResetToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

/**
 * Only approved sub-admins (including sub-admin users) and active super-admins
 * may reset forgotten passwords.
 */
function isUserEligibleForPasswordReset(user) {
  if (!user) return false;
  if (user.role === 'sub_admin') {
    return user.status === 'approved';
  }
  if (user.role === 'super_admin') {
    return !['inactive', 'rejected'].includes(user.status);
  }
  return false;
}

/**
 * Formats a Mongoose User document for safe API responses (excluding sensitive fields).
 */
function sanitizeUser(user) {
  if (!user) return null;
  const raw = typeof user.toObject === 'function' ? user.toObject() : { ...user };
  delete raw.password;
  delete raw.resetPasswordToken;
  delete raw.resetPasswordExpire;
  delete raw.resetLastRequestedAt;
  delete raw.resetRequestWindowStart;
  delete raw.resetRequestCount;
  return {
    ...raw,
    id: raw._id,
    permissions: resolveUserPermissions(raw),
  };
}

async function findUserById(userId) {
  return User.findById(userId);
}

async function findUserByIdWithPassword(userId) {
  return User.findById(userId).select('+password');
}

async function findUserByEmail(email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  return User.findOne({ email: normalized });
}

async function updateUserDetailsById(userId, fieldsToUpdate) {
  return User.findByIdAndUpdate(
    userId,
    { ...fieldsToUpdate, updatedAt: new Date() },
    { new: true, runValidators: true }
  );
}

async function listSuperAdmins() {
  return User.find({ role: 'super_admin' })
    .select('-password')
    .sort({ createdAt: -1 });
}

async function findSuperAdminById(userId) {
  return User.findOne({ _id: userId, role: 'super_admin' }).select('-password');
}

async function countActiveSuperAdmins() {
  return User.countDocuments({
    role: 'super_admin',
    status: { $nin: ['inactive', 'rejected'] },
  });
}

async function updateSuperAdminStatus(userId, status, actorId) {
  return User.findOneAndUpdate(
    { _id: userId, role: 'super_admin' },
    {
      status,
      approvedBy: actorId,
      approvedAt: new Date(),
      updatedAt: new Date(),
    },
    { new: true, runValidators: true }
  ).select('-password');
}

async function deleteSuperAdminById(userId) {
  return User.findOneAndDelete({ _id: userId, role: 'super_admin' });
}

/**
 * Creates a new approved super_admin user; password hashing runs in User pre('save').
 */
async function createSuperAdmin({ name, email, password, companyName, phone }) {
  const payload = {
    name: String(name).trim(),
    email: normalizeEmail(email),
    password,
    companyName: String(companyName || 'System Administration').trim(),
    role: 'super_admin',
    status: 'approved',
    approvedAt: new Date(),
  };

  if (typeof phone === 'string' && phone.trim()) {
    payload.phone = phone.trim();
  }

  return User.create(payload);
}

async function findUserForPasswordReset(email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  return User.findOne({ email: normalized }).select(
    '+resetLastRequestedAt +resetRequestWindowStart +resetRequestCount'
  );
}

async function savePasswordResetToken(
  user,
  { tokenHash, expiresAt, now, windowStart, count }
) {
  user.resetPasswordToken = tokenHash;
  user.resetPasswordExpire = expiresAt;
  user.resetLastRequestedAt = now;
  user.resetRequestWindowStart = windowStart;
  user.resetRequestCount = count;
  user.updatedAt = now;
  return user.save();
}

async function clearPasswordResetToken(user) {
  user.resetPasswordToken = undefined;
  user.resetPasswordExpire = undefined;
  user.updatedAt = new Date();
  return user.save();
}

async function findUserByValidResetToken(tokenHash) {
  return User.findOne({
    resetPasswordToken: tokenHash,
    resetPasswordExpire: { $gt: new Date() },
  }).select('+password +resetPasswordToken +resetPasswordExpire');
}

async function completePasswordReset(user, newPassword) {
  const now = new Date();
  user.password = newPassword;
  user.resetPasswordToken = undefined;
  user.resetPasswordExpire = undefined;
  user.resetLastRequestedAt = undefined;
  user.resetRequestWindowStart = undefined;
  user.resetRequestCount = 0;
  user.tokenVersion = (user.tokenVersion || 0) + 1;
  user.passwordChangedAt = now;
  user.updatedAt = now;
  return user.save();
}

module.exports = {
  normalizeEmail,
  hashResetToken,
  isUserEligibleForPasswordReset,
  sanitizeUser,
  findUserById,
  findUserByIdWithPassword,
  findUserByEmail,
  updateUserDetailsById,
  listSuperAdmins,
  findSuperAdminById,
  countActiveSuperAdmins,
  updateSuperAdminStatus,
  deleteSuperAdminById,
  createSuperAdmin,
  findUserForPasswordReset,
  savePasswordResetToken,
  clearPasswordResetToken,
  findUserByValidResetToken,
  completePasswordReset,
};
