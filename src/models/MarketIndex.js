const mongoose = require('mongoose');

/**
 * DSE index values (DSEX, DSES, DS30), written by the scraper.
 * One document per index per BD day, updated in place during the session.
 */
const marketIndexSchema = new mongoose.Schema({
  name: { type: String, required: true, uppercase: true },
  date: { type: Date, required: true },
  value: { type: Number, required: true },
  change: { type: Number, default: 0 },
  changePercent: { type: Number, default: 0 },
  scrapedAt: { type: Date, default: Date.now },
}, {
  timestamps: true,
  collection: 'marketindices',
});

marketIndexSchema.index({ name: 1, date: -1 }, { unique: true });

module.exports = mongoose.model('MarketIndex', marketIndexSchema);
