const Trade = require('../models/Trade');
const Holding = require('../models/Holding');

/**
 * Read helpers for trades and holdings. Buying and selling live in
 * orderService, which is the only code path that moves money or shares.
 */
class TradeService {
  async findByOrder(orderId) {
    return Trade.findOne({ orderId });
  }

  async getUserTrades(userId, { limit = 50, skip = 0 } = {}) {
    const [trades, total] = await Promise.all([
      Trade.find({ userId }).sort({ executedAt: -1 }).skip(skip).limit(limit),
      Trade.countDocuments({ userId }),
    ]);
    return { trades, total };
  }

  async getUserHoldings(userId) {
    return Holding.find({ userId, quantity: { $gt: 0 } }).sort({ stockCode: 1 });
  }
}

module.exports = new TradeService();
