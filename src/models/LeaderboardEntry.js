const mongoose = require('mongoose');

/** Precomputed leaderboard rows, rebuilt by the worker every few minutes. */
const leaderboardEntrySchema = new mongoose.Schema({
  period: { type: String, enum: ['week', 'month', 'all'], required: true },
  rank: { type: Number, required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  name: { type: String, required: true },
  avatar: { type: String, default: null },
  totalValue: { type: Number, required: true },
  baseValue: { type: Number, required: true },
  pnl: { type: Number, required: true },
  returnPct: { type: Number, required: true },
  totalTrades: { type: Number, default: 0 },
  computedAt: { type: Date, required: true },
}, {
  collection: 'leaderboard_entries',
});

leaderboardEntrySchema.index({ period: 1, rank: 1 });
leaderboardEntrySchema.index({ period: 1, userId: 1 }, { unique: true });

module.exports = mongoose.model('LeaderboardEntry', leaderboardEntrySchema);
