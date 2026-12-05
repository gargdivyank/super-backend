const mongoose = require('mongoose');
const User = require('../models/User');
const AdminAccess = require('../models/AdminAccess');
const { resolveUserPermissions } = require('../constants/permissions');

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const normalizeCompanyKey = (name) =>
  typeof name === 'string'
    ? name.trim().toLowerCase().replace(/[-_\s]+/g, ' ')
    : '';

const pickPreferredCompanyLabel = (current, candidate) => {
  if (!current) return candidate;
  const score = (val) => {
    let s = 0;
    if (!/[-_]/.test(val)) s += 2;
    if (/^[A-Z]/.test(val)) s += 1;
    return s;
  };
  return score(candidate) > score(current) ? candidate : current;
};

/**
 * Fetches paginated sub-admins with their active landing page access and KPI summary.
 */
async function findPaginatedSubAdmins({
  status,
  company,
  landingPage,
  search,
  page = 1,
  limit = 10,
} = {}) {
  const query = { role: 'sub_admin' };

  if (status && ['pending', 'approved', 'rejected'].includes(status)) {
    query.status = status;
  }

  if (typeof company === 'string' && company.trim() !== '') {
    const tokens = normalizeCompanyKey(company)
      .split(' ')
      .filter(Boolean)
      .map(escapeRegex);
    if (tokens.length > 0) {
      query.companyName = new RegExp(`^\\s*${tokens.join('[-_\\s]+')}\\s*$`, 'i');
    }
  }

  if (landingPage && landingPage !== 'all') {
    if (landingPage === 'unassigned') {
      const assignedIds = await AdminAccess.distinct('subAdmin', { status: 'active' });
      query._id = { $nin: assignedIds };
    } else if (mongoose.Types.ObjectId.isValid(landingPage)) {
      const matchingSubAdminIds = await AdminAccess.distinct('subAdmin', {
        landingPage,
        status: 'active',
      });
      query._id = { $in: matchingSubAdminIds };
    } else {
      return {
        subAdmins: [],
        total: 0,
        pagination: {},
        summary: await getSubAdminSummary(),
      };
    }
  }

  if (typeof search === 'string' && search.trim() !== '') {
    const escaped = escapeRegex(search.trim());
    query.$or = [
      { name: { $regex: escaped, $options: 'i' } },
      { email: { $regex: escaped, $options: 'i' } },
      { phone: { $regex: escaped, $options: 'i' } },
      { companyName: { $regex: escaped, $options: 'i' } },
    ];
  }

  const pageNum = Math.max(parseInt(page, 10) || 1, 1);
  const limitNum = Math.max(parseInt(limit, 10) || 10, 1);
  const startIndex = (pageNum - 1) * limitNum;

  const [total, subAdmins, summary] = await Promise.all([
    User.countDocuments(query),
    User.find(query)
      .select('-password')
      .populate('approvedBy', 'name email')
      .sort({ createdAt: -1 })
      .skip(startIndex)
      .limit(limitNum),
    getSubAdminSummary(),
  ]);

  const subAdminIds = subAdmins.map((sa) => sa._id);
  const activeAccessRecords = subAdminIds.length
    ? await AdminAccess.find({
        subAdmin: { $in: subAdminIds },
        status: 'active',
      }).populate('landingPage', 'name url')
    : [];

  const accessBySubAdmin = new Map();
  for (const record of activeAccessRecords) {
    const key = record.subAdmin.toString();
    if (!accessBySubAdmin.has(key)) {
      accessBySubAdmin.set(key, []);
    }
    accessBySubAdmin.get(key).push(record);
  }

  const subAdminsWithAccess = subAdmins.map((subAdmin) => {
    const access = accessBySubAdmin.get(subAdmin._id.toString()) || [];
    return {
      ...subAdmin.toObject(),
      permissions: resolveUserPermissions(subAdmin),
      access,
      landingPage: access.length > 0 ? access[0].landingPage : null,
    };
  });

  const pagination = {};
  const endIndex = startIndex + limitNum;
  if (endIndex < total) {
    pagination.next = { page: pageNum + 1, limit: limitNum };
  }
  if (startIndex > 0) {
    pagination.prev = { page: pageNum - 1, limit: limitNum };
  }

  return {
    subAdmins: subAdminsWithAccess,
    total,
    pagination,
    summary,
  };
}

/**
 * Computes KPI summary counts and distinct companies for sub-admins.
 */
async function getSubAdminSummary() {
  const [totalSubAdmins, approvedCount, pendingCount, rejectedCount, rawCompanies, allSubAdminIds] =
    await Promise.all([
      User.countDocuments({ role: 'sub_admin' }),
      User.countDocuments({ role: 'sub_admin', status: 'approved' }),
      User.countDocuments({ role: 'sub_admin', status: 'pending' }),
      User.countDocuments({ role: 'sub_admin', status: 'rejected' }),
      User.distinct('companyName', { role: 'sub_admin' }),
      User.distinct('_id', { role: 'sub_admin' }),
    ]);

  const assignedLandingPagesCount = allSubAdminIds.length
    ? await AdminAccess.countDocuments({
        subAdmin: { $in: allSubAdminIds },
        status: 'active',
      })
    : 0;

  const companyMap = new Map();
  for (const rawName of rawCompanies) {
    if (typeof rawName !== 'string') continue;
    const trimmed = rawName.trim();
    if (!trimmed) continue;
    const key = normalizeCompanyKey(trimmed);
    companyMap.set(key, pickPreferredCompanyLabel(companyMap.get(key), trimmed));
  }

  const companies = Array.from(companyMap.values()).sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: 'base' })
  );

  return {
    totalSubAdmins,
    approvedCount,
    pendingCount,
    rejectedCount,
    assignedLandingPagesCount,
    companies,
  };
}

/**
 * Builds deduplicated sorted company display names from raw company strings.
 */
function buildUniqueCompanies(rawCompanies) {
  const companyMap = new Map();
  for (const rawName of rawCompanies) {
    if (typeof rawName !== 'string') continue;
    const trimmed = rawName.trim();
    if (!trimmed) continue;
    const key = normalizeCompanyKey(trimmed);
    companyMap.set(key, pickPreferredCompanyLabel(companyMap.get(key), trimmed));
  }
  return Array.from(companyMap.values()).sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: 'base' })
  );
}

/**
 * Fetches paginated sub-admins/users sharing the current sub-admin's assigned landing pages.
 */
async function findManagedSubAdminsForUser(
  currentUserId,
  { status, company, search, page = 1, limit = 10 } = {}
) {
  const accessRecords = await AdminAccess.find({
    subAdmin: currentUserId,
    status: 'active',
  });

  const landingPageIds = accessRecords.map((r) => r.landingPage);
  if (landingPageIds.length === 0) {
    return {
      users: [],
      total: 0,
      pagination: {},
      summary: {
        totalUsers: 0,
        approvedCount: 0,
        pendingCount: 0,
        rejectedCount: 0,
        companies: [],
      },
    };
  }

  const records = await AdminAccess.find({
    landingPage: { $in: landingPageIds },
    status: 'active',
  }).populate('subAdmin', 'name email companyName phone status role permissions createdAt');

  const deduped = new Map();
  const selfId = currentUserId.toString();
  for (const record of records) {
    const u = record.subAdmin;
    if (!u) continue;
    const id = u._id?.toString();
    if (!id || id === selfId) continue;
    if (!deduped.has(id)) deduped.set(id, u);
  }

  const allUsers = Array.from(deduped.values())
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map((u) => ({
      ...u.toObject(),
      permissions: resolveUserPermissions(u),
    }));

  const summary = {
    totalUsers: allUsers.length,
    approvedCount: allUsers.filter((u) => u.status === 'approved').length,
    pendingCount: allUsers.filter((u) => u.status === 'pending').length,
    rejectedCount: allUsers.filter((u) => u.status === 'rejected').length,
    companies: buildUniqueCompanies(allUsers.map((u) => u.companyName)),
  };

  let filtered = allUsers;

  if (status && ['pending', 'approved', 'rejected'].includes(status)) {
    filtered = filtered.filter((u) => u.status === status);
  }

  if (typeof company === 'string' && company.trim() !== '' && company !== 'all') {
    const targetCompanyKey = normalizeCompanyKey(company);
    filtered = filtered.filter(
      (u) => normalizeCompanyKey(u.companyName) === targetCompanyKey
    );
  }

  const searchTrim = typeof search === 'string' ? search.trim() : '';
  if (searchTrim) {
    const q = searchTrim.toLowerCase();
    filtered = filtered.filter((u) => {
      const name = (u.name || '').toLowerCase();
      const email = (u.email || '').toLowerCase();
      const phone = (u.phone || '').toLowerCase();
      const companyName = (u.companyName || '').toLowerCase();
      return (
        name.includes(q) ||
        email.includes(q) ||
        phone.includes(q) ||
        companyName.includes(q)
      );
    });
  }

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
  const total = filtered.length;
  const startIndex = (pageNum - 1) * limitNum;
  const pagedUsers = filtered.slice(startIndex, startIndex + limitNum);

  const pagination = {};
  const endIndex = startIndex + limitNum;
  if (endIndex < total) {
    pagination.next = { page: pageNum + 1, limit: limitNum };
  }
  if (startIndex > 0) {
    pagination.prev = { page: pageNum - 1, limit: limitNum };
  }

  return {
    users: pagedUsers,
    total,
    pagination,
    summary,
  };
}

module.exports = {
  findPaginatedSubAdmins,
  getSubAdminSummary,
  findManagedSubAdminsForUser,
};
