const mongoose = require('mongoose');

/**
 * Refresh tokens are opaque strings "<id>.<secret>". Only a SHA-256 hash of
 * the secret is stored. Each refresh rotates the token; presenting a token
 * that was already rotated revokes the whole family (token theft signal).
 */
const refreshTokenSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  tokenHash: { type: String, required: true },
  expiresAt: { type: Date, required: true },
  revokedAt: { type: Date, default: null },
  replacedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  userAgent: { type: String, default: null },
}, {
  timestamps: true,
  collection: 'refresh_tokens',
});

refreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('RefreshToken', refreshTokenSchema);
