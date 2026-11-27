const mongoose = require('mongoose');

/**
 * Intraday LTP samples written by the scraper on every scheduled run, used
 * for the 1D chart. Old ticks expire automatically after 10 days.
 */
const intradayTickSchema = new mongoose.Schema({
  stockId: { type: mongoose.Schema.Types.ObjectId, ref: 'StockMetadata', required: true },
  date: { type: Date, required: true }, // BD day
  ts: { type: Date, required: true },
  ltp: { type: Number, required: true },
  volume: { type: Number, default: 0 },
}, {
  collection: 'intradayticks',
});

intradayTickSchema.index({ stockId: 1, ts: 1 });
intradayTickSchema.index({ ts: 1 }, { expireAfterSeconds: 10 * 24 * 3600 });

module.exports = mongoose.model('IntradayTick', intradayTickSchema);
