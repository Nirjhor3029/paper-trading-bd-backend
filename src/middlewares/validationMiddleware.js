const Joi = require('joi');

const fail = (res, error) => res.status(400).json({
  success: false,
  message: error.details[0].message.replace(/"/g, ''),
  details: error.details.map((d) => d.message.replace(/"/g, '')),
  timestamp: new Date().toISOString(),
});

const validate = (schema) => (req, res, next) => {
  const { error, value } = schema.validate(req.body || {}, { abortEarly: false, stripUnknown: true });
  if (error) return fail(res, error);
  req.body = value;
  return next();
};

/** Express 5 makes req.query read-only, so validated values go to req.validQuery. */
const validateQuery = (schema) => (req, res, next) => {
  const { error, value } = schema.validate(req.query || {}, { abortEarly: false, stripUnknown: true });
  if (error) return fail(res, error);
  req.validQuery = value;
  return next();
};

const email = Joi.string().trim().lowercase().email().max(254);
const password = Joi.string().min(6).max(128);

const validateStockUpdate = validate(Joi.object({
  name: Joi.string().trim().max(200),
  sector: Joi.string().trim().max(100),
  isActive: Joi.boolean(),
}).min(1));

const validateRegister = validate(Joi.object({
  name: Joi.string().trim().min(1).max(60).required(),
  email: email.required(),
  password: password.required(),
}));

const validateLogin = validate(Joi.object({
  email: email.required(),
  password: Joi.string().max(128).required(),
}));

const validateForgotPassword = validate(Joi.object({
  email: email.required(),
}));

// Legacy shape accepted `token`; v1 uses `otp`. Both carry the emailed code.
const validateResetPassword = validate(Joi.object({
  email: email.required(),
  otp: Joi.string().pattern(/^\d{6}$/),
  token: Joi.string().pattern(/^\d{6}$/),
  password: password.required(),
}).or('otp', 'token'));

const validateChangePassword = validate(Joi.object({
  currentPassword: Joi.string().allow('').max(128).default(''),
  newPassword: password.required(),
}));

module.exports = {
  Joi,
  validate,
  validateQuery,
  validateStockUpdate,
  validateRegister,
  validateLogin,
  validateForgotPassword,
  validateResetPassword,
  validateChangePassword,
};
