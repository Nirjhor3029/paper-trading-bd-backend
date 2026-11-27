const User = require('../models/User');
const tokenService = require('../services/tokenService');
const { UnauthorizedError, ForbiddenError } = require('../utils/errors');

const readBearer = (req) => {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : null;
};

const resolveUser = async (token) => {
  let userId;
  try {
    userId = tokenService.verifyAccess(token);
  } catch (error) {
    if (error.name === 'TokenExpiredError') throw new UnauthorizedError('Token expired');
    throw new UnauthorizedError('Invalid token');
  }
  const user = await User.findById(userId);
  if (!user) throw new UnauthorizedError('User belonging to this token no longer exists');
  if (!user.isActive) throw new UnauthorizedError('User account is deactivated');
  return user;
};

const protect = async (req, res, next) => {
  try {
    const token = readBearer(req);
    if (!token) return next(new UnauthorizedError('Not authorized, no token provided'));
    req.user = await resolveUser(token);
    return next();
  } catch (error) {
    return next(error);
  }
};

/** Attaches req.user when a valid token is present, but never rejects. */
const optionalAuth = async (req, res, next) => {
  const token = readBearer(req);
  if (token) {
    try {
      req.user = await resolveUser(token);
    } catch (e) {
      req.user = null;
    }
  }
  next();
};

const requireAdmin = (req, res, next) => {
  if (!req.user) return next(new UnauthorizedError());
  if (req.user.role !== 'admin') return next(new ForbiddenError('Admin access required'));
  return next();
};

// Kept for older imports.
const generateToken = (userId) => tokenService.signLegacy(userId);

module.exports = { protect, optionalAuth, requireAdmin, generateToken };
