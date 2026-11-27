const express = require('express');
const { rateLimit } = require('express-rate-limit');
const config = require('../config');
const ResponseFormatter = require('../utils/response');
const marketHours = require('../utils/marketHours');
const { protect, optionalAuth, requireAdmin } = require('../middlewares/authMiddleware');
const {
  Joi, validate, validateQuery, validateRegister, validateLogin, validateForgotPassword,
  validateResetPassword, validateChangePassword, validateStockUpdate,
} = require('../middlewares/validationMiddleware');
const authService = require('../services/authService');
const tokenService = require('../services/tokenService');
const orderService = require('../services/orderService');
const portfolioService = require('../services/portfolioService');
const leaderboardService = require('../services/leaderboardService');
const marketService = require('../services/marketService');
const watchlistService = require('../services/watchlistService');
const alertService = require('../services/alertService');
const learnService = require('../services/learnService');
const stockService = require('../services/stockService');
const Trade = require('../models/Trade');
const Device = require('../models/Device');
const dto = require('../dtos/v1.dto');
const { NotFoundError, BadRequestError } = require('../utils/errors');

const router = express.Router();
const ok = ResponseFormatter.success;

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skip: () => config.isTest,
  message: { success: false, message: 'অনেকবার চেষ্টা করা হয়েছে। ১৫ মিনিট পর আবার চেষ্টা করুন।' },
});

const ua = (req) => (req.headers['user-agent'] || '').slice(0, 200) || null;
const code = Joi.string().trim().uppercase().pattern(/^[A-Z0-9&.-]{1,20}$/);

// ---------------- Auth ----------------
router.post('/auth/register', authLimiter, validateRegister, async (req, res) => {
  const { user, tokens } = await authService.registerV1(req.body, ua(req));
  ResponseFormatter.created(res, dto.session(user, tokens), 'Registration successful');
});

router.post('/auth/login', authLimiter, validateLogin, async (req, res) => {
  const { user, tokens } = await authService.loginV1(req.body, ua(req));
  ok(res, dto.session(user, tokens), 'Login successful');
});

router.post('/auth/google', authLimiter, validate(Joi.object({ idToken: Joi.string().required() })), async (req, res) => {
  const { user, tokens } = await authService.googleSignIn(req.body.idToken, ua(req));
  ok(res, dto.session(user, tokens), 'Login successful');
});

router.post('/auth/refresh', validate(Joi.object({ refreshToken: Joi.string().required() })), async (req, res) => {
  const { user, tokens } = await authService.refresh(req.body.refreshToken, ua(req));
  ok(res, dto.session(user, tokens), 'Token refreshed');
});

router.post('/auth/logout', validate(Joi.object({ refreshToken: Joi.string().allow('') })), async (req, res) => {
  if (req.body.refreshToken) await authService.logout(req.body.refreshToken);
  ok(res, null, 'Logged out');
});

router.post('/auth/forgot-password', authLimiter, validateForgotPassword, async (req, res) => {
  const result = await authService.requestPasswordReset(req.body);
  ok(res, null, result.message);
});

router.post('/auth/reset-password', authLimiter, validateResetPassword, async (req, res) => {
  const user = await authService.resetPasswordWithOtp({ ...req.body, otp: req.body.otp || req.body.token });
  const tokens = await tokenService.issuePair(user._id, ua(req));
  ok(res, dto.session(user, tokens), 'Password reset successful');
});

router.post('/auth/change-password', protect, validateChangePassword, async (req, res) => {
  const user = await authService.changePassword(req.user._id, req.body);
  const tokens = await tokenService.issuePair(user._id, ua(req));
  ok(res, dto.session(user, tokens), 'Password changed');
});

// ---------------- Me ----------------
router.get('/me', protect, async (req, res) => {
  const { user, wallet } = await authService.getProfile(req.user._id);
  ok(res, { user: user.toPublic(), wallet: dto.wallet(wallet) }, 'Profile');
});

router.patch('/me', protect, validate(Joi.object({
  name: Joi.string().trim().min(1).max(60),
  avatar: Joi.string().uri().max(500).allow(null),
}).min(1)), async (req, res) => {
  Object.assign(req.user, req.body);
  await req.user.save();
  ok(res, { user: req.user.toPublic() }, 'Profile updated');
});

router.delete('/me', protect, validate(Joi.object({ password: Joi.string().allow('').max(128) })), async (req, res) => {
  await authService.deleteAccount(req.user._id, req.body);
  ok(res, null, 'Account deleted');
});

// ---------------- Market ----------------
router.get('/market/status', (req, res) => ok(res, marketHours.status(), 'Market status'));

router.get('/market/summary', async (req, res) => ok(res, await marketService.summary(), 'Market summary'));

router.get('/stocks', validateQuery(Joi.object({
  q: Joi.string().trim().max(50).allow(''),
  sector: Joi.string().trim().max(100),
  sort: Joi.string().valid('code', 'ltp', 'change', 'volume', 'value', 'trade').default('code'),
  order: Joi.string().valid('asc', 'desc'),
  filter: Joi.string().valid('all', 'gainers', 'losers').default('all'),
  limit: Joi.number().integer().min(1).max(500).default(50),
  offset: Joi.number().integer().min(0).default(0),
})), async (req, res) => {
  const { items, total, limit, offset } = await marketService.listStocks(req.validQuery);
  ok(res, items, 'Stocks', 200, { meta: { total, limit, offset } });
});

router.get('/stocks/sectors', async (req, res) => ok(res, await marketService.sectors(), 'Sectors'));

router.get('/stocks/:code', optionalAuth, async (req, res) => {
  ok(res, await marketService.stockDetail(req.params.code, req.user ? req.user._id : null), 'Stock detail');
});

router.get('/stocks/:code/candles', validateQuery(Joi.object({
  range: Joi.string().valid('1D', '1W', '1M', '3M', '6M', '1Y').default('1M'),
})), async (req, res) => {
  ok(res, await marketService.candles(req.params.code, req.validQuery.range), 'Candles');
});

// ---------------- Orders & trades ----------------
router.post('/orders', protect, validate(Joi.object({
  stockCode: code.required(),
  side: Joi.string().uppercase().valid('BUY', 'SELL').required(),
  quantity: Joi.number().integer().min(1).max(1000000).required(),
  type: Joi.string().uppercase().valid('MARKET').default('MARKET'),
})), async (req, res) => {
  const idempotencyKey = (req.headers['idempotency-key'] || '').toString().slice(0, 100) || undefined;
  const { order, duplicate } = await orderService.placeOrder(req.user._id, { ...req.body, idempotencyKey });
  const messages = {
    FILLED: 'অর্ডার পূরণ হয়েছে',
    PENDING: 'বাজার বন্ধ। বাজার খুললে অর্ডারটি পূরণ হবে।',
    REJECTED: 'অর্ডার পূরণ করা যায়নি',
  };
  const status = duplicate ? 200 : (order.status === 'PENDING' ? 202 : 201);
  ok(res, dto.order(order), messages[order.status] || 'Order', status, { duplicate });
});

router.get('/orders', protect, validateQuery(Joi.object({
  status: Joi.string().uppercase().valid('PENDING', 'FILLED', 'CANCELLED', 'REJECTED'),
  limit: Joi.number().integer().min(1).max(200).default(50),
})), async (req, res) => {
  const orders = await orderService.listOrders(req.user._id, req.validQuery);
  ok(res, orders.map(dto.order), 'Orders');
});

router.delete('/orders/:id', protect, async (req, res) => {
  const order = await orderService.cancelOrder(req.user._id, req.params.id);
  ok(res, dto.order(order), 'অর্ডার বাতিল হয়েছে');
});

router.get('/trades', protect, validateQuery(Joi.object({
  limit: Joi.number().integer().min(1).max(100).default(30),
  cursor: Joi.string().pattern(/^[a-f0-9]{24}$/),
  stockCode: code,
})), async (req, res) => {
  const { limit, cursor, stockCode } = req.validQuery;
  const filter = { userId: req.user._id };
  if (stockCode) filter.stockCode = stockCode;
  if (cursor) filter._id = { $lt: cursor };
  const rows = await Trade.find(filter).sort({ _id: -1 }).limit(limit + 1).lean();
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit);
  ok(res, items.map(dto.trade), 'Trades', 200, {
    meta: { nextCursor: hasMore ? String(items[items.length - 1]._id) : null },
  });
});

// ---------------- Portfolio ----------------
router.get('/portfolio', protect, async (req, res) => ok(res, await portfolioService.getPortfolio(req.user._id), 'Portfolio'));

router.post('/portfolio/reset', protect, validate(Joi.object({ confirm: Joi.boolean().valid(true).required() })), async (req, res) => {
  ok(res, await portfolioService.resetPortfolio(req.user._id), 'পোর্টফোলিও রিসেট হয়েছে');
});

// ---------------- Watchlist ----------------
router.get('/watchlist', protect, async (req, res) => ok(res, await watchlistService.getWithQuotes(req.user._id), 'Watchlist'));

router.post('/watchlist', protect, validate(Joi.object({ stockCode: code.required() })), async (req, res) => {
  await watchlistService.add(req.user._id, req.body.stockCode);
  ResponseFormatter.created(res, await watchlistService.getWithQuotes(req.user._id), 'ওয়াচলিস্টে যোগ হয়েছে');
});

router.delete('/watchlist/:stockCode', protect, async (req, res) => {
  await watchlistService.remove(req.user._id, req.params.stockCode);
  ok(res, await watchlistService.getWithQuotes(req.user._id), 'ওয়াচলিস্ট থেকে সরানো হয়েছে');
});

// ---------------- Leaderboard ----------------
const periodQuery = validateQuery(Joi.object({
  period: Joi.string().valid('week', 'month', 'all').default('all'),
  limit: Joi.number().integer().min(1).max(200).default(50),
  offset: Joi.number().integer().min(0).default(0),
}));

router.get('/leaderboard', periodQuery, async (req, res) => {
  const { period, limit, offset } = req.validQuery;
  const result = await leaderboardService.getLeaderboard(period, { limit, offset });
  ok(res, result.items, 'Leaderboard', 200, {
    meta: { total: result.total, period: result.period, computedAt: result.computedAt },
  });
});

router.get('/leaderboard/me', protect, periodQuery, async (req, res) => {
  ok(res, await leaderboardService.getMyRank(req.user._id, req.validQuery.period), 'My rank');
});

// ---------------- Alerts & notifications ----------------
router.get('/alerts', protect, async (req, res) => ok(res, (await alertService.list(req.user._id)).map(dto.alert), 'Alerts'));

router.post('/alerts', protect, validate(Joi.object({
  stockCode: code.required(),
  targetPrice: Joi.number().positive().max(1000000).required(),
  direction: Joi.string().uppercase().valid('ABOVE', 'BELOW').required(),
})), async (req, res) => {
  ResponseFormatter.created(res, dto.alert(await alertService.create(req.user._id, req.body)), 'অ্যালার্ট চালু হয়েছে');
});

router.delete('/alerts/:id', protect, async (req, res) => {
  await alertService.remove(req.user._id, req.params.id);
  ok(res, null, 'অ্যালার্ট মুছে ফেলা হয়েছে');
});

router.get('/notifications', protect, async (req, res) => {
  ok(res, (await alertService.notifications(req.user._id)).map(dto.notification), 'Notifications');
});

router.post('/notifications/read', protect, async (req, res) => {
  await alertService.markAllRead(req.user._id);
  ok(res, null, 'Marked as read');
});

router.post('/devices', protect, validate(Joi.object({
  fcmToken: Joi.string().max(4096).required(),
  platform: Joi.string().valid('android', 'ios', 'web').default('android'),
})), async (req, res) => {
  await Device.findOneAndUpdate(
    { fcmToken: req.body.fcmToken },
    { $set: { userId: req.user._id, platform: req.body.platform, lastSeenAt: new Date() } },
    { upsert: true },
  );
  ok(res, null, 'Device registered');
});

// ---------------- Learn ----------------
router.get('/learn/progress', protect, async (req, res) => ok(res, await learnService.progress(req.user._id), 'Learning progress'));

router.put('/learn/progress/:lessonId', protect, validate(Joi.object({
  quizScore: Joi.number().integer().min(0).allow(null),
  quizTotal: Joi.number().integer().min(0).allow(null),
})), async (req, res) => {
  const { lessonId } = req.params;
  if (!/^[a-z0-9-]{1,64}$/.test(lessonId)) throw new BadRequestError('Invalid lesson id');
  ok(res, await learnService.complete(req.user._id, lessonId, req.body), 'Lesson completed');
});

// ---------------- Admin ----------------
router.put('/admin/stocks/:code', protect, requireAdmin, validateStockUpdate, async (req, res) => {
  const stock = await stockService.updateMetadata(req.params.code, req.body);
  if (!stock) throw new NotFoundError(`Stock ${req.params.code}`);
  ok(res, { code: stock.code, name: stock.name, sector: stock.sector, isActive: stock.isActive }, 'Stock updated');
});

module.exports = router;
