const mongoose = require('mongoose');

/**
 * A user's position in one stock.
 *
 * costBasis is the total cost (including buy fees) of the shares currently
 * held. avgBuyPrice = costBasis / quantity. Selling removes avgBuyPrice * qty
 * from costBasis, so selling everything and buying again starts fresh.
 * totalBuyQty / totalBuyCost are lifetime counters kept for statistics only.
 */
const holdingSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  stockId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'StockMetadata',
    required: true,
  },
  stockCode: {
    type: String,
    required: true,
    uppercase: true,
  },
  quantity: {
    type: Number,
    required: true,
    min: [0, 'Quantity cannot be negative'],
  },
  avgBuyPrice: {
    type: Number,
    required: true,
    min: 0,
  },
  costBasis: { type: Number, default: 0, min: 0 },
  totalBuyQty: { type: Number, default: 0 },
  totalBuyCost: { type: Number, default: 0 },
  realizedPnL: { type: Number, default: 0 },
  firstBoughtAt: { type: Date, default: Date.now },
  lastTradeAt: { type: Date, default: Date.now },
}, {
  timestamps: true,
  collection: 'holdings',
});

holdingSchema.index({ userId: 1, stockCode: 1 }, { unique: true });
holdingSchema.index({ userId: 1, quantity: -1 });

/** Cost basis for documents written before costBasis existed. */
const COST_BASIS = {
  $ifNull: ['$costBasis', { $multiply: [{ $ifNull: ['$avgBuyPrice', 0] }, { $ifNull: ['$quantity', 0] }] }],
};

/**
 * Update pipeline for a buy. `cost` = gross + fee.
 * Runs atomically on the server, so concurrent buys cannot lose updates.
 */
holdingSchema.statics.buyPipeline = function buyPipeline({ stockId, qty, cost, now }) {
  return [
    {
      $set: {
        stockId,
        costBasis: { $round: [{ $add: [COST_BASIS, cost] }, 2] },
        quantity: { $add: [{ $ifNull: ['$quantity', 0] }, qty] },
        totalBuyQty: { $add: [{ $ifNull: ['$totalBuyQty', 0] }, qty] },
        totalBuyCost: { $round: [{ $add: [{ $ifNull: ['$totalBuyCost', 0] }, cost] }, 2] },
        realizedPnL: { $ifNull: ['$realizedPnL', 0] },
        firstBoughtAt: {
          $cond: [{ $gt: [{ $ifNull: ['$quantity', 0] }, 0] }, { $ifNull: ['$firstBoughtAt', now] }, now],
        },
        lastTradeAt: now,
        createdAt: { $ifNull: ['$createdAt', now] },
        updatedAt: now,
      },
    },
    { $set: { avgBuyPrice: { $round: [{ $divide: ['$costBasis', '$quantity'] }, 4] } } },
  ];
};

/**
 * Update pipeline for a sell. `proceeds` = gross - fee.
 * Must be used with a filter of { quantity: { $gte: qty } }.
 */
holdingSchema.statics.sellPipeline = function sellPipeline({ qty, proceeds, now }) {
  const soldCost = { $multiply: ['$avgBuyPrice', qty] };
  return [
    { $set: { costBasis: COST_BASIS } },
    {
      $set: {
        realizedPnL: { $round: [{ $add: [{ $ifNull: ['$realizedPnL', 0] }, { $subtract: [proceeds, soldCost] }] }, 2] },
        costBasis: { $round: [{ $max: [0, { $subtract: ['$costBasis', soldCost] }] }, 2] },
        quantity: { $subtract: ['$quantity', qty] },
        lastTradeAt: now,
        updatedAt: now,
      },
    },
    {
      $set: {
        costBasis: { $cond: [{ $eq: ['$quantity', 0] }, 0, '$costBasis'] },
        avgBuyPrice: { $cond: [{ $eq: ['$quantity', 0] }, 0, '$avgBuyPrice'] },
      },
    },
  ];
};

module.exports = mongoose.model('Holding', holdingSchema);
