const mongoose = require('mongoose');

/** End-of-day portfolio value per user, used for weekly and monthly returns. */
const portfolioSnapshotSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  date: { type: Date, required: true }, // BD day (midnight UTC of Dhaka date)
  value: { type: Number, required: true },
}, {
  timestamps: true,
  collection: 'portfolio_snapshots',
});

portfolioSnapshotSchema.index({ userId: 1, date: -1 }, { unique: true });

module.exports = mongoose.model('PortfolioSnapshot', portfolioSnapshotSchema);
