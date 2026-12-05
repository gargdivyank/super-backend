const mongoose = require('mongoose');
const LandingPage = require('../models/LandingPage');
const Lead = require('../models/Lead');

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Normalizes a URL string into host (without leading "www."), pathname, and ?tk= param.
 */
function normalizeUrlParts(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  try {
    const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withProtocol);
    const hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (!hostname) return null;
    const port = parsed.port ? `:${parsed.port}` : '';
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    const tk = parsed.searchParams.get('tk')?.trim() || '';

    return {
      hostWithPort: `${hostname}${port}`,
      pathname,
      tk,
    };
  } catch {
    return null;
  }
}

/**
 * Strips the tracking key (?tk=...) query parameter from a URL for storing originalUrl.
 */
function stripTrackingKeyFromUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;

  try {
    const parsed = new URL(trimmed);
    parsed.searchParams.delete('tk');
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

/**
 * Resolves an active LandingPage from:
 * 1) Explicit trackingKey (body or ?tk= in candidate URLs)
 * 2) Explicit landingPageId (valid ObjectId)
 * 3) Domain/URL match against candidateUrls (pageUrl, siteUrl, Origin, Referer)
 * Returns { landingPage, reason } where landingPage is null if missing or inactive.
 */
async function resolveActiveLandingPage({
  trackingKey,
  landingPageId,
  candidateUrls = [],
} = {}) {
  const parsedCandidates = (Array.isArray(candidateUrls) ? candidateUrls : [])
    .map((u) => normalizeUrlParts(u))
    .filter(Boolean);

  // 1. Explicit trackingKey (from body or ?tk= in pageUrl/Referer)
  const explicitKey =
    typeof trackingKey === 'string' && trackingKey.trim() !== ''
      ? trackingKey.trim()
      : parsedCandidates.find((c) => c.tk)?.tk || '';

  if (explicitKey) {
    const lp = await LandingPage.findOne({ trackingKey: explicitKey });
    if (!lp) {
      return { landingPage: null, reason: 'not_found' };
    }
    if (lp.status !== 'active') {
      return { landingPage: null, reason: 'inactive' };
    }
    return { landingPage: lp, reason: 'matched_tracking_key' };
  }

  // 2. Explicit landingPageId
  if (
    typeof landingPageId === 'string' &&
    mongoose.Types.ObjectId.isValid(landingPageId.trim())
  ) {
    const lp = await LandingPage.findById(landingPageId.trim());
    if (!lp) {
      return { landingPage: null, reason: 'not_found' };
    }
    if (lp.status !== 'active') {
      return { landingPage: null, reason: 'inactive' };
    }
    return { landingPage: lp, reason: 'matched_id' };
  }

  // 3. Domain / URL matching from pageUrl, Origin, or Referer
  if (parsedCandidates.length === 0) {
    return { landingPage: null, reason: 'not_found' };
  }

  const allLandingPages = await LandingPage.find().select(
    '_id name originalUrl url trackingKey status includeDefaultFields formFields'
  );

  let bestMatch = null;
  let bestScore = 0;

  for (let candidateIdx = 0; candidateIdx < parsedCandidates.length; candidateIdx += 1) {
    const candidate = parsedCandidates[candidateIdx];

    for (const lp of allLandingPages) {
      const registeredUrls = [normalizeUrlParts(lp.originalUrl), normalizeUrlParts(lp.url)].filter(
        Boolean
      );

      for (const target of registeredUrls) {
        if (candidate.hostWithPort !== target.hostWithPort) continue;

        const pathExact = candidate.pathname === target.pathname;
        // Score components: exact host+path > host-only; active > inactive; earlier candidate > later
        const baseScore = pathExact ? 2000 : 1000;
        const activeBonus = lp.status === 'active' ? 500 : 0;
        const candidatePriority = Math.max(0, 100 - candidateIdx);
        const totalScore = baseScore + activeBonus + candidatePriority;

        if (totalScore > bestScore) {
          bestScore = totalScore;
          bestMatch = lp;
        }
      }
    }
  }

  if (!bestMatch) {
    return { landingPage: null, reason: 'not_found' };
  }

  if (bestMatch.status !== 'active') {
    return { landingPage: null, reason: 'inactive' };
  }

  return { landingPage: bestMatch, reason: 'matched_url' };
}

const SORT_MAP = {
  newest: { createdAt: -1 },
  oldest: { createdAt: 1 },
  name_asc: { name: 1 },
  name_desc: { name: -1 },
};

/**
 * Builds a MongoDB filter for landing page queries.
 */
function buildLandingPageFilter({ status, search } = {}) {
  const query = {};

  if (status && ['active', 'inactive'].includes(status)) {
    query.status = status;
  }

  if (typeof search === 'string') {
    const normalized = search.trim();
    if (normalized) {
      const escaped = escapeRegex(normalized);
      query.$or = [
        { name: { $regex: escaped, $options: 'i' } },
        { description: { $regex: escaped, $options: 'i' } },
        { url: { $regex: escaped, $options: 'i' } },
      ];
    }
  }

  return query;
}

/**
 * Resolves the sort specification for landing page queries.
 */
function resolveLandingPageSort(sort) {
  return SORT_MAP[sort] || SORT_MAP.newest;
}

/**
 * Fetches paginated landing pages along with summary KPI counts.
 */
async function findPaginatedLandingPages({ status, search, sort, page = 1, limit = 10 } = {}) {
  const query = buildLandingPageFilter({ status, search });
  const sortSpec = resolveLandingPageSort(sort);
  const pageNum = Math.max(parseInt(page, 10) || 1, 1);
  const limitNum = Math.max(parseInt(limit, 10) || 10, 1);
  const startIndex = (pageNum - 1) * limitNum;

  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

  let findQuery = LandingPage.find(query)
    .populate('createdBy', 'name email')
    .sort(sortSpec)
    .skip(startIndex)
    .limit(limitNum);

  if (sort === 'name_asc' || sort === 'name_desc') {
    findQuery = findQuery.collation({ locale: 'en', strength: 2 });
  }

  const [total, landingPages, totalPagesCount, activeCount, inactiveCount, recentLeadsCount] =
    await Promise.all([
      LandingPage.countDocuments(query),
      findQuery,
      LandingPage.countDocuments(),
      LandingPage.countDocuments({ status: 'active' }),
      LandingPage.countDocuments({ status: 'inactive' }),
      Lead.countDocuments({ createdAt: { $gte: thirtyDaysAgo } }),
    ]);

  const pagination = {};
  const endIndex = startIndex + limitNum;

  if (endIndex < total) {
    pagination.next = { page: pageNum + 1, limit: limitNum };
  }

  if (startIndex > 0) {
    pagination.prev = { page: pageNum - 1, limit: limitNum };
  }

  return {
    landingPages,
    total,
    pagination,
    summary: {
      totalPages: totalPagesCount,
      activePages: activeCount,
      inactivePages: inactiveCount,
      recentLeads: recentLeadsCount,
    },
  };
}

module.exports = {
  buildLandingPageFilter,
  resolveLandingPageSort,
  findPaginatedLandingPages,
  normalizeUrlParts,
  stripTrackingKeyFromUrl,
  resolveActiveLandingPage,
};
