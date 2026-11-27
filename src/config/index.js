require('dotenv').config();

const env = process.env.NODE_ENV || 'development';

const jwtSecret = process.env.JWT_SECRET || (env === 'production' ? null : 'dse-trading-jwt-secret-dev');
if (!jwtSecret) {
  throw new Error('JWT_SECRET must be set in production');
}

const num = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

module.exports = {
  env,
  isTest: env === 'test',
  port: parseInt(process.env.PORT, 10) || 5000,
  mongodb: {
    uri: process.env.MONGODB_URI || 'mongodb://localhost:27017/dse_scraper',
  },
  cors: {
    origin: process.env.CORS_ORIGIN || '*',
  },
  jwt: {
    secret: jwtSecret,
    accessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '15m',
    refreshTtlDays: num(process.env.JWT_REFRESH_TTL_DAYS, 30),
    // Legacy /api/auth/* routes keep their long-lived token for the old React Native app.
    legacyExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  },
  trading: {
    startingCapital: num(process.env.STARTING_CAPITAL, 100000),
    feeRate: num(process.env.BROKERAGE_FEE_RATE, 0.005),
    resetCooldownDays: num(process.env.PORTFOLIO_RESET_COOLDOWN_DAYS, 30),
  },
  market: {
    timezoneOffsetMinutes: 6 * 60, // Asia/Dhaka, no DST
    openTime: process.env.MARKET_OPEN_TIME || '10:00',
    closeTime: process.env.MARKET_CLOSE_TIME || '14:30',
    // Sunday (0) to Thursday (4)
    tradingDays: [0, 1, 2, 3, 4],
    holidays: (process.env.MARKET_HOLIDAYS || '').split(',').map((s) => s.trim()).filter(Boolean),
    alwaysOpen: process.env.MARKET_ALWAYS_OPEN === 'true',
  },
  otp: {
    ttlMinutes: num(process.env.OTP_TTL_MINUTES, 10),
    maxAttempts: num(process.env.OTP_MAX_ATTEMPTS, 5),
  },
  mail: {
    host: process.env.SMTP_HOST || null,
    port: num(process.env.SMTP_PORT, 587),
    user: process.env.SMTP_USER || null,
    pass: process.env.SMTP_PASS || null,
    from: process.env.MAIL_FROM || 'DSE Sim <no-reply@dsesim.app>',
  },
  google: {
    clientIds: (process.env.GOOGLE_CLIENT_IDS || '').split(',').map((s) => s.trim()).filter(Boolean),
  },
  worker: {
    enabled: process.env.WORKER_ENABLED !== 'false' && env !== 'test',
  },
};
