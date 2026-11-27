const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('../config');
const RefreshToken = require('../models/RefreshToken');
const { UnauthorizedError } = require('../utils/errors');

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

const accessTtlSeconds = () => {
  const m = /^(\d+)([smhd])$/.exec(config.jwt.accessExpiresIn);
  if (!m) return 900;
  return Number(m[1]) * { s: 1, m: 60, h: 3600, d: 86400 }[m[2]];
};

class TokenService {
  signAccess(userId) {
    return jwt.sign({ sub: String(userId), typ: 'access' }, config.jwt.secret, { expiresIn: config.jwt.accessExpiresIn });
  }

  signLegacy(userId) {
    return jwt.sign({ id: String(userId) }, config.jwt.secret, { expiresIn: config.jwt.legacyExpiresIn });
  }

  verifyAccess(token) {
    const decoded = jwt.verify(token, config.jwt.secret);
    if (decoded.typ && decoded.typ !== 'access') throw new UnauthorizedError('Invalid token');
    return decoded.sub || decoded.id;
  }

  async issueRefresh(userId, userAgent = null) {
    const secret = crypto.randomBytes(32).toString('hex');
    const doc = await RefreshToken.create({
      userId,
      tokenHash: sha256(secret),
      expiresAt: new Date(Date.now() + config.jwt.refreshTtlDays * 86400 * 1000),
      userAgent,
    });
    return { token: `${doc._id}.${secret}`, doc };
  }

  async issuePair(userId, userAgent = null) {
    const { token } = await this.issueRefresh(userId, userAgent);
    return {
      accessToken: this.signAccess(userId),
      refreshToken: token,
      expiresIn: accessTtlSeconds(),
      tokenType: 'Bearer',
    };
  }

  parse(token) {
    const [id, secret] = String(token || '').split('.');
    if (!id || !secret || !/^[a-f0-9]{24}$/.test(id)) throw new UnauthorizedError('Invalid refresh token');
    return { id, secret };
  }

  /** Rotate: the presented token is revoked and a new pair is returned. */
  async rotate(token, userAgent = null) {
    const { id, secret } = this.parse(token);
    const doc = await RefreshToken.findById(id);
    if (!doc || doc.tokenHash !== sha256(secret)) throw new UnauthorizedError('Invalid refresh token');
    if (doc.revokedAt) {
      // Reuse of a rotated token: assume it was stolen and end every session.
      await RefreshToken.updateMany({ userId: doc.userId, revokedAt: null }, { $set: { revokedAt: new Date() } });
      throw new UnauthorizedError('Refresh token was already used. Please sign in again.');
    }
    if (doc.expiresAt < new Date()) throw new UnauthorizedError('Refresh token expired');

    const next = await this.issueRefresh(doc.userId, userAgent);
    const revoked = await RefreshToken.updateOne(
      { _id: doc._id, revokedAt: null },
      { $set: { revokedAt: new Date(), replacedBy: next.doc._id } },
    );
    if (revoked.modifiedCount !== 1) {
      await RefreshToken.deleteOne({ _id: next.doc._id });
      throw new UnauthorizedError('Refresh token was already used. Please sign in again.');
    }
    return {
      userId: doc.userId,
      accessToken: this.signAccess(doc.userId),
      refreshToken: next.token,
      expiresIn: accessTtlSeconds(),
      tokenType: 'Bearer',
    };
  }

  async revoke(token) {
    try {
      const { id, secret } = this.parse(token);
      await RefreshToken.updateOne({ _id: id, tokenHash: sha256(secret), revokedAt: null }, { $set: { revokedAt: new Date() } });
    } catch (e) {
      // Logging out with a bad token is a no-op.
    }
  }

  async revokeAll(userId) {
    await RefreshToken.updateMany({ userId, revokedAt: null }, { $set: { revokedAt: new Date() } });
  }
}

module.exports = new TokenService();
