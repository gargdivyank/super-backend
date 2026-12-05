const mongoose = require('mongoose');
const Lead = require('../models/Lead');
require('../models/LandingPage');

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const resolveLeadSort = (sortBy, sortOrder) => {
  const dir = sortOrder === 'asc' ? 1 : -1;
  switch (sortBy) {
    case 'lead':
      return { firstName: dir, lastName: dir, createdAt: -1 };
    case 'contact':
      return { email: dir, createdAt: -1 };
    case 'landingPage':
      return { landingPage: dir, createdAt: -1 };
    case 'status':
      return { status: dir, createdAt: -1 };
    case 'lastContacted':
      return { lastContacted: dir, createdAt: -1 };
    case 'createdAt':
    default:
      return { createdAt: dir };
  }
};

const toObjectId = (val) =>
  typeof val === 'string' && mongoose.Types.ObjectId.isValid(val)
    ? new mongoose.Types.ObjectId(val)
    : val;

async function getLeadSummaryCounts(baseQuery = {}) {
  const match = { ...baseQuery };
  if (match.landingPage) {
    if (Array.isArray(match.landingPage?.$in)) {
      match.landingPage = { $in: match.landingPage.$in.map(toObjectId) };
    } else {
      match.landingPage = toObjectId(match.landingPage);
    }
  }

  const rows = await Lead.aggregate([
    { $match: match },
    { $group: { _id: '$status', count: { $sum: 1 } } },
  ]);

  const counts = {
    totalLeads: 0,
    newCount: 0,
    contactedCount: 0,
    qualifiedCount: 0,
    convertedCount: 0,
    lostCount: 0,
  };

  for (const row of rows) {
    const count = row.count || 0;
    counts.totalLeads += count;
    if (row._id === 'new') counts.newCount = count;
    else if (row._id === 'contacted') counts.contactedCount = count;
    else if (row._id === 'qualified') counts.qualifiedCount = count;
    else if (row._id === 'converted') counts.convertedCount = count;
    else if (row._id === 'lost') counts.lostCount = count;
  }

  return counts;
}

/**
 * Builds a MongoDB search filter across lead fields including combined full name.
 * Matches single fields (firstName, lastName, email, phone, company) as well as
 * "firstName lastName" and "lastName firstName" so full-name searches match.
 */
function buildLeadSearchFilter(search) {
  if (typeof search !== 'string') return null;

  const normalized = search.trim().replace(/\s+/g, ' ');
  if (!normalized) return null;

  const escaped = escapeRegex(normalized);

  const trimmedFirstName = { $trim: { input: { $ifNull: ['$firstName', ''] } } };
  const trimmedLastName = { $trim: { input: { $ifNull: ['$lastName', ''] } } };

  const fullNameExpr = {
    $trim: {
      input: { $concat: [trimmedFirstName, ' ', trimmedLastName] },
    },
  };

  const reverseFullNameExpr = {
    $trim: {
      input: { $concat: [trimmedLastName, ' ', trimmedFirstName] },
    },
  };

  return {
    $or: [
      { firstName: { $regex: escaped, $options: 'i' } },
      { lastName: { $regex: escaped, $options: 'i' } },
      { email: { $regex: escaped, $options: 'i' } },
      { phone: { $regex: escaped, $options: 'i' } },
      { company: { $regex: escaped, $options: 'i' } },
      {
        $expr: {
          $regexMatch: {
            input: fullNameExpr,
            regex: escaped,
            options: 'i',
          },
        },
      },
      {
        $expr: {
          $regexMatch: {
            input: reverseFullNameExpr,
            regex: escaped,
            options: 'i',
          },
        },
      },
    ],
  };
}

/**
 * Attaches a lead search filter to an existing MongoDB query object.
 */
function applyLeadSearchFilter(query, search) {
  const searchFilter = buildLeadSearchFilter(search);
  if (!searchFilter) return query;

  if (!query.$or) {
    query.$or = searchFilter.$or;
  } else {
    query.$and = query.$and ? [...query.$and, searchFilter] : [searchFilter];
  }

  return query;
}

/**
 * Fetches paginated leads, pagination metadata, and optional status summary counts.
 */
async function findPaginatedLeads(
  query,
  { page = 1, limit = 10, sortBy = 'createdAt', sortOrder = 'desc', summaryBaseQuery = null } = {}
) {
  const pageNum = Math.max(parseInt(page, 10) || 1, 1);
  const limitNum = Math.max(parseInt(limit, 10) || 10, 1);
  const startIndex = (pageNum - 1) * limitNum;
  const sortSpec = resolveLeadSort(sortBy, sortOrder);

  let findQuery = Lead.find(query)
    .populate('landingPage', 'name url')
    .sort(sortSpec)
    .skip(startIndex)
    .limit(limitNum);

  if (sortBy === 'lead' || sortBy === 'contact' || sortBy === 'status') {
    findQuery = findQuery.collation({ locale: 'en', strength: 2 });
  }

  const tasks = [Lead.countDocuments(query), findQuery];
  if (summaryBaseQuery) {
    tasks.push(getLeadSummaryCounts(summaryBaseQuery));
  }

  const [total, leads, summary] = await Promise.all(tasks);

  const pagination = {};
  const endIndex = startIndex + limitNum;

  if (endIndex < total) {
    pagination.next = { page: pageNum + 1, limit: limitNum };
  }

  if (startIndex > 0) {
    pagination.prev = { page: pageNum - 1, limit: limitNum };
  }

  return summary ? { leads, total, pagination, summary } : { leads, total, pagination };
}

/**
 * Fetches all matching leads for export for a pre-scoped query.
 */
async function findLeadsForExport(query) {
  return Lead.find(query)
    .populate('landingPage', 'name url')
    .sort({ createdAt: -1 });
}

module.exports = {
  buildLeadSearchFilter,
  applyLeadSearchFilter,
  findPaginatedLeads,
  findLeadsForExport,
  getLeadSummaryCounts,
};
