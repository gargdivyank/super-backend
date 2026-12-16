const express = require('express');
const User = require('../models/User');
const LandingPage = require('../models/LandingPage');
const Lead = require('../models/Lead');
const AccessRequest = require('../models/AccessRequest');
const AdminAccess = require('../models/AdminAccess');
const { protect, authorize, authorizePermissions } = require('../middleware/auth');
const asyncHandler = require('../utils/asyncHandler');
const { PERMISSIONS } = require('../constants/permissions');

const router = express.Router();

// Protect all routes after this middleware
router.use(protect);

// @desc    Get super admin dashboard stats
// @route   GET /api/dashboard/super-admin
// @access  Private (Super Admin only)
router.get('/super-admin', [
  authorize('super_admin'),
  authorizePermissions(PERMISSIONS.DASHBOARD_VIEW)
], asyncHandler(async (req, res) => {
  const { startDate, endDate } = req.query;

  let dateFilter = {};
  if (startDate || endDate) {
    dateFilter.createdAt = {};
    if (startDate) {
      dateFilter.createdAt.$gte = new Date(startDate);
    }
    if (endDate) {
      dateFilter.createdAt.$lte = new Date(endDate);
    }
  }

  // Get counts
  const [
    totalLandingPages,
    totalSubAdmins,
    totalLeads,
    pendingAccessRequests,
    approvedAccessRequests,
    rejectedAccessRequests,
    pendingSubAdmins,
    approvedSubAdmins,
    rejectedSubAdmins
  ] = await Promise.all([
    LandingPage.countDocuments(),
    User.countDocuments({ role: 'sub_admin' }),
    Lead.countDocuments(dateFilter),
    AccessRequest.countDocuments({ status: 'pending' }),
    AccessRequest.countDocuments({ status: 'approved' }),
    AccessRequest.countDocuments({ status: 'rejected' }),
    User.countDocuments({ role: 'sub_admin', status: 'pending' }),
    User.countDocuments({ role: 'sub_admin', status: 'approved' }),
    User.countDocuments({ role: 'sub_admin', status: 'rejected' })
  ]);

  // Get leads by status
  const leadsByStatus = await Lead.aggregate([
    { $match: dateFilter },
    {
      $group: {
        _id: '$status',
        count: { $sum: 1 }
      }
    }
  ]);

  // Get leads by date (last 30 days)
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

  const leadsByDate = await Lead.aggregate([
    { 
      $match: { 
        createdAt: { $gte: thirtyDaysAgo },
        ...dateFilter
      } 
    },
    {
      $group: {
        _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
        count: { $sum: 1 }
      }
    },
    { $sort: { _id: 1 } }
  ]);

  // Get recent activity records for aggregation
  const [
    recentLeads,
    recentAccessRequests,
    recentSubAdmins,
    recentLandingPages
  ] = await Promise.all([
    Lead.find(dateFilter)
      .populate('landingPage', 'name')
      .sort({ createdAt: -1 })
      .limit(10),
    AccessRequest.find()
      .populate('subAdmin', 'name companyName')
      .populate('landingPage', 'name')
      .sort({ createdAt: -1 })
      .limit(10),
    User.find({ role: 'sub_admin', ...dateFilter })
      .sort({ createdAt: -1 })
      .limit(10),
    LandingPage.find(dateFilter)
      .sort({ createdAt: -1 })
      .limit(10)
  ]);

  const activities = [];

  recentLeads.forEach(lead => {
    const leadFullName = [lead.firstName, lead.lastName].filter(Boolean).join(' ') || lead.email;
    activities.push({
      id: `lead-${lead._id}`,
      type: 'lead',
      title: `New lead collected`,
      description: `Lead "${leadFullName}" collected on "${lead.landingPage?.name || 'Unknown'}"`,
      time: lead.createdAt,
      icon: 'FileText',
      color: 'purple'
    });
  });

  recentAccessRequests.forEach(request => {
    activities.push({
      id: `req-${request._id}`,
      type: 'access_request',
      title: `Access request ${request.status}`,
      description: `Sub Admin ${request.subAdmin?.name || 'Unknown'} requested access to "${request.landingPage?.name || 'Unknown'}"`,
      time: request.updatedAt || request.createdAt,
      icon: 'Clock',
      color: request.status === 'approved' ? 'green' : request.status === 'rejected' ? 'red' : 'yellow'
    });
  });

  recentSubAdmins.forEach(admin => {
    activities.push({
      id: `admin-${admin._id}`,
      type: 'sub_admin',
      title: `New sub admin registered`,
      description: `${admin.name} (${admin.companyName}) - Status: ${admin.status}`,
      time: admin.createdAt,
      icon: 'Users',
      color: 'green'
    });
  });

  recentLandingPages.forEach(lp => {
    activities.push({
      id: `lp-${lp._id}`,
      type: 'landing_page',
      title: `New landing page created`,
      description: `Landing page "${lp.name}" has been created`,
      time: lp.createdAt,
      icon: 'Globe',
      color: 'blue'
    });
  });

  const recentActivities = activities
    .sort((a, b) => new Date(b.time) - new Date(a.time))
    .slice(0, 10);

  const stats = {
    overview: {
      totalLandingPages,
      totalSubAdmins,
      totalLeads,
      pendingAccessRequests,
      approvedAccessRequests,
      rejectedAccessRequests,
      pendingSubAdmins,
      approvedSubAdmins,
      rejectedSubAdmins
    },
    leadsByStatus: leadsByStatus.reduce((acc, item) => {
      acc[item._id || 'new'] = item.count;
      return acc;
    }, {}),
    leadsByDate,
    recentActivities
  };

  res.status(200).json({
    success: true,
    data: stats
  });
}));

// @desc    Get sub admin dashboard stats
// @route   GET /api/dashboard/sub-admin
// @access  Private (Sub Admin only)
router.get('/sub-admin', [
  authorize('sub_admin'),
  authorizePermissions(PERMISSIONS.DASHBOARD_VIEW)
], asyncHandler(async (req, res) => {
  const { startDate, endDate } = req.query;

  // Get sub admin's assigned landing pages
  const accessRecords = await AdminAccess.find({
    subAdmin: req.user.id,
    status: 'active'
  });

  const landingPageIds = accessRecords.map(record => record.landingPage);
  
  if (landingPageIds.length === 0) {
    return res.status(200).json({
      success: true,
      data: {
        overview: {
          totalLandingPages: 0,
          totalLeads: 0,
          newLeads: 0,
          contactedLeads: 0,
          qualifiedLeads: 0,
          convertedLeads: 0,
          lostLeads: 0
        },
        leadsByDate: [],
        recentLeads: []
      }
    });
  }

  let dateFilter = {};
  if (startDate || endDate) {
    dateFilter.createdAt = {};
    if (startDate) {
      dateFilter.createdAt.$gte = new Date(startDate);
    }
    if (endDate) {
      dateFilter.createdAt.$lte = new Date(endDate);
    }
  }

  // Add landing page filter
  const leadFilter = { ...dateFilter, landingPage: { $in: landingPageIds } };

  // Get lead statistics
  const leadsByStatus = await Lead.aggregate([
    { $match: leadFilter },
    {
      $group: {
        _id: '$status',
        count: { $sum: 1 }
      }
    }
  ]);

  const totalLeads = leadsByStatus.reduce((sum, item) => sum + item.count, 0);
  
  const leadStats = {
    totalLeads,
    newLeads: 0,
    contactedLeads: 0,
    qualifiedLeads: 0,
    convertedLeads: 0,
    lostLeads: 0
  };

  leadsByStatus.forEach(stat => {
    if (stat._id) {
      leadStats[`${stat._id}Leads`] = stat.count;
    }
  });

  // Get leads by date (last 30 days)
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

  const leadsByDate = await Lead.aggregate([
    { 
      $match: { 
        landingPage: { $in: landingPageIds },
        createdAt: { $gte: thirtyDaysAgo },
        ...dateFilter
      } 
    },
    {
      $group: {
        _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
        count: { $sum: 1 }
      }
    },
    { $sort: { _id: 1 } }
  ]);

  // Get recent leads and access requests for sub-admin activities
  const [recentLeads, recentAccessRequests] = await Promise.all([
    Lead.find(leadFilter)
      .populate('landingPage', 'name url')
      .sort({ createdAt: -1 })
      .limit(10),
    AccessRequest.find({ subAdmin: req.user.id })
      .populate('landingPage', 'name')
      .sort({ createdAt: -1 })
      .limit(10)
  ]);

  const activities = [];

  recentLeads.forEach(lead => {
    const leadFullName = [lead.firstName, lead.lastName].filter(Boolean).join(' ') || lead.email || lead.phone || 'Lead';
    const contactTag = lead.email || lead.phone;
    // Lead collected activity
    activities.push({
      id: `lead-new-${lead._id}`,
      type: 'lead_collected',
      title: `New lead collected`,
      description: contactTag ? `Lead: ${leadFullName} (${contactTag})` : `Lead: ${leadFullName}`,
      time: lead.createdAt,
      icon: 'FileText',
      color: 'green'
    });

    // Lead status update activity (if status is not 'new')
    if (lead.status !== 'new') {
      activities.push({
        id: `lead-status-${lead._id}`,
        type: 'lead_status',
        title: `Lead status updated to ${lead.status}`,
        description: `Lead: ${leadFullName} marked as ${lead.status}`,
        time: lead.updatedAt || lead.createdAt,
        icon: 'TrendingUp',
        color: 'purple'
      });
    }
  });

  recentAccessRequests.forEach(request => {
    activities.push({
      id: `req-${request._id}`,
      type: 'access_request',
      title: `Access request ${request.status}`,
      description: `Requested access to landing page "${request.landingPage?.name || 'Unknown'}"`,
      time: request.updatedAt || request.createdAt,
      icon: 'Users',
      color: request.status === 'approved' ? 'green' : request.status === 'rejected' ? 'red' : 'yellow'
    });
  });

  const recentActivities = activities
    .sort((a, b) => new Date(b.time) - new Date(a.time))
    .slice(0, 10);

  const stats = {
    overview: {
      totalLandingPages: landingPageIds.length,
      ...leadStats
    },
    leadsByDate,
    recentLeads,
    recentActivities
  };

  res.status(200).json({
    success: true,
    data: stats
  });
}));

module.exports = router; 