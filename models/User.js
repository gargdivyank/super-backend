const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { getDefaultPermissions, normalizePermissions } = require('../constants/permissions');

const userSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, 'Please provide a name'],
    trim: true,
    maxlength: [50, 'Name cannot be more than 50 characters']
  },
  email: {
    type: String,
    required: [true, 'Please provide an email'],
    unique: true,
    lowercase: true,
    match: [
      /^\w+([\.-]?\w+)*@\w+([\.-]?\w+)*(\.\w{2,3})+$/,
      'Please provide a valid email'
    ]
  },
  password: {
    type: String,
    required: [true, 'Please provide a password'],
    minlength: [6, 'Password must be at least 6 characters'],
    select: false
  },
  role: {
    type: String,
    enum: ['super_admin', 'sub_admin'],
    default: 'sub_admin'
  },
  permissions: {
    type: [String],
    default: function permissionsDefault() {
      return getDefaultPermissions(this.role);
    }
  },
  companyName: {
    type: String,
    required: [true, 'Please provide company name'],
    trim: true
  },
  phone: {
    type: String,
    required: false, // or false if optional
  },
  
  status: {
    type: String,
    enum: ['pending', 'approved', 'rejected', 'inactive'],
    default: 'pending'
  },
  approvedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  approvedAt: {
    type: Date
  },
  tokenVersion: {
    type: Number,
    default: 0
  },
  passwordChangedAt: {
    type: Date
  },
  resetPasswordToken: {
    type: String,
    select: false
  },
  resetPasswordExpire: {
    type: Date,
    select: false
  },
  resetLastRequestedAt: {
    type: Date,
    select: false
  },
  resetRequestWindowStart: {
    type: Date,
    select: false
  },
  resetRequestCount: {
    type: Number,
    default: 0,
    select: false
  },
  createdAt: {
    type: Date,
    default: Date.now
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
});

// Encrypt password before saving
userSchema.pre('save', async function(next) {
  if (!this.isModified('password')) {
    return next();
  }
  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
});

// Normalize permissions. If an explicit empty array is stored, keep it (minimal access).
// If missing/invalid and empty after normalize, fall back to role defaults.
userSchema.pre('save', function(next) {
  const normalized = normalizePermissions(this.permissions);
  if (normalized.length > 0) {
    this.permissions = normalized;
    return next();
  }
  if (Array.isArray(this.permissions) && this.permissions.length === 0) {
    this.permissions = [];
    return next();
  }
  this.permissions = getDefaultPermissions(this.role);
  next();
});

// Sign JWT and return
userSchema.methods.getSignedJwtToken = function() {
  return jwt.sign(
    { id: this._id, role: this.role, tokenVersion: this.tokenVersion || 0 },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRE }
  );
};

// Match user entered password to hashed password in database
userSchema.methods.matchPassword = async function(enteredPassword) {
  return await bcrypt.compare(enteredPassword, this.password);
};

module.exports = mongoose.model('User', userSchema); 