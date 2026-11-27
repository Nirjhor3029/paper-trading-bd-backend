const logger = require('../utils/logger');
const ResponseFormatter = require('../utils/response');
const { NotFoundError } = require('../utils/errors');

/**
 * 404 Not Found Middleware
 * Catches requests to non-existent routes
 */
const notFound = (req, res, next) => {
  next(new NotFoundError(`Route ${req.originalUrl}`));
};

/**
 * Global Error Handler
 * Handles all errors and sends consistent responses
 */
// eslint-disable-next-line no-unused-vars
const errorHandler = (err, req, res, next) => {
  const statusCode = err.statusCode || err.status || 500;

  const logLevel = statusCode >= 500 ? 'error' : 'warn';
  logger[logLevel](`${err.name || 'Error'}: ${err.message}`, {
    stack: statusCode >= 500 ? err.stack : undefined,
    path: req.path,
    method: req.method,
    statusCode,
  });

  // Operational errors (expected)
  if (err.isOperational) {
    return ResponseFormatter.error(res, err.message, statusCode, err.details || null);
  }

  // Malformed JSON body
  if (err.type === 'entity.parse.failed') {
    return ResponseFormatter.error(res, 'Request body is not valid JSON', 400);
  }

  // Mongoose validation error
  if (err.name === 'ValidationError' && err.errors) {
    const details = Object.values(err.errors).map((e) => e.message);
    return ResponseFormatter.validationError(res, details);
  }

  // Mongoose cast error (invalid ID)
  if (err.name === 'CastError') {
    return ResponseFormatter.error(res, 'Invalid ID format', 400);
  }

  // Duplicate key error (MongoDB)
  if (err.code === 11000) {
    const field = Object.keys(err.keyValue || {})[0] || 'value';
    return ResponseFormatter.error(res, `${field} already exists`, 409);
  }

  // JWT errors
  if (err.name === 'JsonWebTokenError') {
    return ResponseFormatter.error(res, 'Invalid token', 401);
  }

  if (err.name === 'TokenExpiredError') {
    return ResponseFormatter.error(res, 'Token expired', 401);
  }

  const isProd = process.env.NODE_ENV === 'production';
  const message = isProd && statusCode >= 500 ? 'Something went wrong' : err.message;
  const details = isProd ? null : { stack: err.stack };

  return ResponseFormatter.error(res, message, statusCode, details);
};

module.exports = { notFound, errorHandler };
