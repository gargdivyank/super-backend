const User = require('../models/User');
const { resolveUserPermissions } = require('../constants/permissions');

function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

/**
 * Formats a Mongoose User document for safe API responses (excluding password).
 */
function sanitizeUser(user) {
  if (!user) return null;
  const raw = typeof user.toObject === 'function' ? user.toObject() : { ...user };
  delete raw.password;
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

module.exports = {
  normalizeEmail,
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
};
