const crypto = require('crypto');
const config = require('../config');
const User = require('../models/User');
const Wallet = require('../models/Wallet');
const Transaction = require('../models/Transaction');
const tokenService = require('./tokenService');
const { sendMail } = require('./mailer');
const { BadRequestError, UnauthorizedError, ConflictError, NotFoundError, AppError } = require('../utils/errors');

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const GENERIC_RESET_MESSAGE = 'If that email is registered, a 6-digit code has been sent to it.';

class AuthService {
  async createAccount({ name, email, password, googleId = null, avatar = null }) {
    const normalized = String(email).toLowerCase().trim();
    if (await User.exists({ email: normalized })) throw new ConflictError('Email already registered');

    const user = await User.create({ name, email: normalized, password: password || undefined, googleId, avatar });
    const capital = config.trading.startingCapital;
    await Wallet.create({ userId: user._id, balance: capital, totalDeposited: capital });
    await Transaction.create({
      userId: user._id,
      type: 'SIGNUP_BONUS',
      direction: 'CREDIT',
      amount: capital,
      balanceBefore: 0,
      balanceAfter: capital,
      description: 'Virtual starting capital',
    });
    return user;
  }

  async verifyCredentials({ email, password }) {
    const user = await User.findOne({ email: String(email).toLowerCase().trim() }).select('+password');
    if (!user || !(await user.comparePassword(password))) {
      throw new UnauthorizedError('Invalid email or password');
    }
    if (!user.isActive) throw new UnauthorizedError('User account is deactivated');
    user.lastLoginAt = new Date();
    await user.save({ validateBeforeSave: false });
    return user;
  }

  // ---- v1 (access + refresh tokens) ----

  async registerV1(input, userAgent) {
    const user = await this.createAccount(input);
    return { user, tokens: await tokenService.issuePair(user._id, userAgent) };
  }

  async loginV1(input, userAgent) {
    const user = await this.verifyCredentials(input);
    return { user, tokens: await tokenService.issuePair(user._id, userAgent) };
  }

  async refresh(refreshToken, userAgent) {
    const tokens = await tokenService.rotate(refreshToken, userAgent);
    const user = await User.findById(tokens.userId);
    if (!user || !user.isActive) throw new UnauthorizedError('User account is not available');
    return { user, tokens };
  }

  async logout(refreshToken) {
    await tokenService.revoke(refreshToken);
  }

  async googleSignIn(idToken, userAgent) {
    if (!config.google.clientIds.length) {
      throw new AppError('Google sign-in is not configured on this server', 501);
    }
    // eslint-disable-next-line global-require
    const { OAuth2Client } = require('google-auth-library');
    const client = new OAuth2Client();
    let payload;
    try {
      const ticket = await client.verifyIdToken({ idToken, audience: config.google.clientIds });
      payload = ticket.getPayload();
    } catch (err) {
      throw new UnauthorizedError('Google sign-in failed');
    }
    if (!payload || !payload.email || !payload.email_verified) throw new UnauthorizedError('Google account email is not verified');

    let user = await User.findOne({ $or: [{ googleId: payload.sub }, { email: payload.email.toLowerCase() }] });
    if (!user) {
      user = await this.createAccount({
        name: payload.name || payload.email.split('@')[0],
        email: payload.email,
        googleId: payload.sub,
        avatar: payload.picture || null,
      });
    } else if (!user.googleId) {
      user.googleId = payload.sub;
      await user.save({ validateBeforeSave: false });
    }
    if (!user.isActive) throw new UnauthorizedError('User account is deactivated');
    return { user, tokens: await tokenService.issuePair(user._id, userAgent) };
  }

  async getProfile(userId) {
    const user = await User.findById(userId);
    if (!user) throw new NotFoundError('User');
    const wallet = await Wallet.findOne({ userId });
    return { user, wallet };
  }

  /** Emails a 6-digit code. The response never contains the code. */
  async requestPasswordReset({ email }) {
    const user = await User.findOne({ email: String(email).toLowerCase().trim() });
    if (user && user.isActive) {
      const otp = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      await User.updateOne({ _id: user._id }, {
        $set: {
          passwordResetOtpHash: sha256(`${user._id}:${otp}`),
          passwordResetOtpExpires: new Date(Date.now() + config.otp.ttlMinutes * 60000),
          passwordResetOtpAttempts: 0,
        },
      });
      await sendMail({
        to: user.email,
        subject: 'DSE Sim পাসওয়ার্ড রিসেট কোড',
        text: `আপনার পাসওয়ার্ড রিসেট কোড: ${otp}\nকোডটি ${config.otp.ttlMinutes} মিনিট পর্যন্ত কাজ করবে। আপনি অনুরোধ না করে থাকলে এই ইমেইল উপেক্ষা করুন।`,
      });
    }
    return { message: GENERIC_RESET_MESSAGE };
  }

  async resetPasswordWithOtp({ email, otp, password }) {
    const user = await User.findOne({ email: String(email).toLowerCase().trim() })
      .select('+passwordResetOtpHash +passwordResetOtpExpires +passwordResetOtpAttempts +password');
    const invalid = new BadRequestError('কোডটি ভুল অথবা মেয়াদ শেষ হয়ে গেছে');
    if (!user || !user.passwordResetOtpHash || !user.passwordResetOtpExpires) throw invalid;
    if (user.passwordResetOtpExpires < new Date()) throw invalid;
    if ((user.passwordResetOtpAttempts || 0) >= config.otp.maxAttempts) {
      throw new BadRequestError('অনেকবার ভুল কোড দেওয়া হয়েছে। নতুন কোড চান।');
    }

    const expected = Buffer.from(user.passwordResetOtpHash, 'hex');
    const actual = Buffer.from(sha256(`${user._id}:${String(otp)}`), 'hex');
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      await User.updateOne({ _id: user._id }, { $inc: { passwordResetOtpAttempts: 1 } });
      throw invalid;
    }

    user.password = password;
    user.passwordResetOtpHash = undefined;
    user.passwordResetOtpExpires = undefined;
    user.passwordResetOtpAttempts = 0;
    await user.save();
    await tokenService.revokeAll(user._id);
    return user;
  }

  async changePassword(userId, { currentPassword, newPassword }) {
    const user = await User.findById(userId).select('+password');
    if (!user) throw new NotFoundError('User');
    if (user.password && !(await user.comparePassword(currentPassword))) {
      throw new UnauthorizedError('Current password is incorrect');
    }
    user.password = newPassword;
    await user.save();
    await tokenService.revokeAll(user._id);
    return user;
  }

  /** Permanently delete the account and everything tied to it (Play Store requirement). */
  async deleteAccount(userId, { password } = {}) {
    const user = await User.findById(userId).select('+password');
    if (!user) throw new NotFoundError('User');
    if (user.password && !(await user.comparePassword(password || ''))) {
      throw new UnauthorizedError('Password is incorrect');
    }
    /* eslint-disable global-require */
    const collections = [
      require('../models/Wallet'), require('../models/Holding'), require('../models/Order'),
      require('../models/Trade'), require('../models/Transaction'), require('../models/Watchlist'),
      require('../models/PriceAlert'), require('../models/RefreshToken'), require('../models/PortfolioSnapshot'),
      require('../models/LeaderboardEntry'), require('../models/Device'), require('../models/Notification'),
      require('../models/LessonProgress'),
    ];
    /* eslint-enable global-require */
    await Promise.all(collections.map((M) => M.deleteMany({ userId })));
    await User.deleteOne({ _id: userId });
  }

  // ---- legacy /api/auth/* (old React Native app) ----

  async register(input) {
    const user = await this.createAccount(input);
    return { user, token: tokenService.signLegacy(user._id) };
  }

  async login(input) {
    const user = await this.verifyCredentials(input);
    return { user, token: tokenService.signLegacy(user._id) };
  }

  async forgotPassword({ email }) {
    return this.requestPasswordReset({ email });
  }

  async resetPassword({ email, token, otp, password }) {
    const user = await this.resetPasswordWithOtp({ email, otp: otp || token, password });
    return { user, token: tokenService.signLegacy(user._id) };
  }

  async changePasswordLegacy(userId, input) {
    const user = await this.changePassword(userId, input);
    return { user, token: tokenService.signLegacy(user._id) };
  }
}

module.exports = new AuthService();
