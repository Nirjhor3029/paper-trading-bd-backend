const mongoose = require('mongoose');

/**
 * An order a user placed. The server always decides the fill price from the
 * latest scraped LTP. When the market is closed the order waits as PENDING
 * and the worker fills it at the first fresh price of the next session.
 */
const orderSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  stockId: { type: mongoose.Schema.Types.ObjectId, ref: 'StockMetadata', required: true },
  stockCode: { type: String, required: true, uppercase: true },
  side: { type: String, enum: ['BUY', 'SELL'], required: true },
  type: { type: String, enum: ['MARKET'], default: 'MARKET' },
  quantity: { type: Number, required: true, min: 1 },
  status: {
    type: String,
    enum: ['PENDING', 'FILLED', 'CANCELLED', 'REJECTED'],
    default: 'PENDING',
    index: true,
  },
  // Price shown to the user when they placed it (for reference only).
  quotedPrice: { type: Number, default: null },
  fillPrice: { type: Number, default: null },
  grossAmount: { type: Number, default: null },
  fee: { type: Number, default: null },
  netAmount: { type: Number, default: null },
  realizedPnL: { type: Number, default: null },
  rejectReason: { type: String, default: null },
  tradeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Trade', default: null },
  idempotencyKey: { type: String, default: undefined },
  placedAt: { type: Date, default: Date.now },
  filledAt: { type: Date, default: null },
  cancelledAt: { type: Date, default: null },
}, {
  timestamps: true,
  collection: 'orders',
});

orderSchema.index({ userId: 1, placedAt: -1 });
orderSchema.index({ status: 1, placedAt: 1 });
orderSchema.index(
  { userId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } },
);

module.exports = mongoose.model('Order', orderSchema);
