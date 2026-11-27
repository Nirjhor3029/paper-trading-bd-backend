const mongoose = require('mongoose');
const config = require('../config');
const Order = require('../models/Order');
const Trade = require('../models/Trade');
const Holding = require('../models/Holding');
const Wallet = require('../models/Wallet');
const Transaction = require('../models/Transaction');
const User = require('../models/User');
const Notification = require('../models/Notification');
const priceService = require('./priceService');
const { executablePrice, changePercent } = require('./priceService');
const marketHours = require('../utils/marketHours');
const { runInTransaction } = require('../utils/transaction');
const { round2, round4 } = require('../utils/money');
const logger = require('../utils/logger');
const { BadRequestError, NotFoundError, ConflictError } = require('../utils/errors');

const REJECT = {
  INSUFFICIENT_FUNDS: 'অপর্যাপ্ত ব্যালান্স',
  INSUFFICIENT_SHARES: 'পর্যাপ্ত শেয়ার নেই',
  NO_PRICE: 'এই শেয়ারের দাম পাওয়া যায়নি',
};

class BusinessReject extends Error {
  constructor(code) {
    super(REJECT[code] || code);
    this.code = code;
  }
}

const quote = (price, qty, side) => {
  const gross = round2(price * qty);
  const fee = round2(gross * config.trading.feeRate);
  const net = side === 'BUY' ? round2(gross + fee) : round2(gross - fee);
  return { gross, fee, net };
};

class OrderService {
  /**
   * Place a market order. Fills immediately while the market is open,
   * otherwise queues it as PENDING. The client never sets the price.
   */
  async placeOrder(userId, { stockCode, side, quantity, idempotencyKey }, now = new Date()) {
    if (idempotencyKey) {
      const existing = await Order.findOne({ userId, idempotencyKey });
      if (existing) return { order: existing, duplicate: true };
    }

    const stock = await priceService.getStockByCode(stockCode);
    if (stock.isActive === false) throw new BadRequestError(`${stock.code} এখন লেনদেনের জন্য বন্ধ`);

    const latest = await priceService.latestPrice(stock._id);
    const price = executablePrice(latest);
    if (!price) throw new BadRequestError(REJECT.NO_PRICE);

    // Early checks give a clear error before anything is written.
    // The fill re-checks atomically, so these are not the safety net.
    const { net } = quote(price, quantity, side);
    if (side === 'BUY') {
      const wallet = await Wallet.findOne({ userId }).lean();
      if (!wallet) throw new BadRequestError('Wallet not found');
      const pendingBuys = await this.pendingBuyReserve(userId);
      if (wallet.balance - pendingBuys < net) throw new BadRequestError(REJECT.INSUFFICIENT_FUNDS);
    } else {
      const holding = await Holding.findOne({ userId, stockCode: stock.code }).lean();
      const pendingSells = await this.pendingSellQty(userId, stock.code);
      if (!holding || holding.quantity - pendingSells < quantity) throw new BadRequestError(REJECT.INSUFFICIENT_SHARES);
    }

    let order;
    try {
      order = await Order.create({
        userId,
        stockId: stock._id,
        stockCode: stock.code,
        side,
        quantity,
        quotedPrice: price,
        idempotencyKey: idempotencyKey || undefined,
        placedAt: now,
      });
    } catch (err) {
      if (err.code === 11000 && idempotencyKey) {
        const existing = await Order.findOne({ userId, idempotencyKey });
        if (existing) return { order: existing, duplicate: true };
      }
      throw err;
    }

    if (!marketHours.isMarketOpen(now)) {
      return { order, duplicate: false };
    }

    const filled = await this.fillOrder(order._id, price, latest, now);
    return { order: filled, duplicate: false };
  }

  async pendingBuyReserve(userId) {
    const pending = await Order.find({ userId, status: 'PENDING', side: 'BUY' }).lean();
    return round2(pending.reduce((sum, o) => sum + quote(o.quotedPrice || 0, o.quantity, 'BUY').net, 0));
  }

  async pendingSellQty(userId, stockCode) {
    const pending = await Order.find({ userId, status: 'PENDING', side: 'SELL', stockCode }).lean();
    return pending.reduce((sum, o) => sum + o.quantity, 0);
  }

  /**
   * Execute a PENDING order at `price`. Every balance and share change is a
   * conditional atomic update, so two fills can never overdraw a wallet or
   * sell shares twice. With a replica set all writes commit together.
   */
  async fillOrder(orderId, price, snapshot = null, now = new Date()) {
    const order = await Order.findOne({ _id: orderId, status: 'PENDING' });
    if (!order) throw new ConflictError('Order is no longer pending');

    const { gross, fee, net } = quote(price, order.quantity, order.side);

    try {
      await runInTransaction(async (session) => {
        const opts = { session };
        let realizedPnL = null;
        let avgBuyPrice = null;
        let walletAfter;

        if (order.side === 'BUY') {
          walletAfter = await Wallet.findOneAndUpdate(
            { userId: order.userId, balance: { $gte: net } },
            { $inc: { balance: -net, totalBought: gross, totalFeesPaid: fee } },
            { ...opts, returnDocument: 'after' },
          );
          if (!walletAfter) throw new BusinessReject('INSUFFICIENT_FUNDS');

          const holding = await Holding.findOneAndUpdate(
            { userId: order.userId, stockCode: order.stockCode },
            Holding.buyPipeline({ stockId: order.stockId, qty: order.quantity, cost: net, now }),
            { ...opts, upsert: true, returnDocument: 'after', updatePipeline: true },
          );
          avgBuyPrice = holding.avgBuyPrice;
        } else {
          const before = await Holding.findOneAndUpdate(
            { userId: order.userId, stockCode: order.stockCode, quantity: { $gte: order.quantity } },
            Holding.sellPipeline({ qty: order.quantity, proceeds: net, now }),
            { ...opts, returnDocument: 'before', updatePipeline: true },
          );
          if (!before) throw new BusinessReject('INSUFFICIENT_SHARES');

          const beforeAvg = before.costBasis != null && before.quantity > 0
            ? before.costBasis / before.quantity
            : before.avgBuyPrice;
          avgBuyPrice = round4(beforeAvg);
          realizedPnL = round2(net - beforeAvg * order.quantity);

          walletAfter = await Wallet.findOneAndUpdate(
            { userId: order.userId },
            { $inc: { balance: net, totalSold: gross, totalFeesPaid: fee } },
            { ...opts, returnDocument: 'after' },
          );
          if (!walletAfter) throw new BadRequestError('Wallet not found');
        }

        // Keep the stored balance on whole poisha.
        const roundedBalance = round2(walletAfter.balance);
        if (roundedBalance !== walletAfter.balance) {
          await Wallet.updateOne({ _id: walletAfter._id }, { $set: { balance: roundedBalance } }, opts);
        }

        const [trade] = await Trade.create([{
          userId: order.userId,
          orderId: order._id,
          stockId: order.stockId,
          stockCode: order.stockCode,
          side: order.side,
          quantity: order.quantity,
          price,
          grossAmount: gross,
          fee,
          netAmount: net,
          avgBuyPrice,
          realizedPnL,
          realizedPnLPercent: order.side === 'SELL' && avgBuyPrice > 0
            ? round2(((net / order.quantity) - avgBuyPrice) / avgBuyPrice * 100)
            : null,
          marketSnapshot: snapshot ? {
            ltp: snapshot.ltp,
            high: snapshot.high,
            low: snapshot.low,
            changePercent: changePercent(snapshot),
            volume: snapshot.volume,
          } : undefined,
          executedAt: now,
        }], opts);

        const balanceAfter = roundedBalance;
        const balanceBefore = order.side === 'BUY' ? round2(balanceAfter + net) : round2(balanceAfter - net);
        await Transaction.create([{
          userId: order.userId,
          type: order.side,
          direction: order.side === 'BUY' ? 'DEBIT' : 'CREDIT',
          amount: net,
          fee,
          balanceBefore,
          balanceAfter,
          tradeId: trade._id,
          stockCode: order.stockCode,
          description: `${order.side === 'BUY' ? 'Bought' : 'Sold'} ${order.quantity} ${order.stockCode} @ ৳${price}`,
        }], opts);

        const statsInc = { 'stats.totalTrades': 1 };
        if (order.side === 'BUY') statsInc['stats.totalBuys'] = 1;
        else {
          statsInc['stats.totalSells'] = 1;
          statsInc['stats.netPnL'] = realizedPnL;
          if (realizedPnL > 0) {
            statsInc['stats.winningSells'] = 1;
            statsInc['stats.totalProfit'] = realizedPnL;
          } else {
            statsInc['stats.totalLoss'] = -realizedPnL;
          }
        }
        await User.updateOne({ _id: order.userId }, { $inc: statsInc, $set: { lastActiveAt: now } }, opts);

        const updated = await Order.updateOne(
          { _id: order._id, status: 'PENDING' },
          {
            $set: {
              status: 'FILLED',
              fillPrice: price,
              grossAmount: gross,
              fee,
              netAmount: net,
              realizedPnL,
              tradeId: trade._id,
              filledAt: now,
            },
          },
          opts,
        );
        if (updated.modifiedCount !== 1) throw new ConflictError('Order is no longer pending');
      });
    } catch (err) {
      if (err instanceof BusinessReject) {
        await Order.updateOne(
          { _id: order._id, status: 'PENDING' },
          { $set: { status: 'REJECTED', rejectReason: err.code } },
        );
        const rejected = await Order.findById(order._id);
        rejected.rejectMessage = err.message;
        return rejected;
      }
      throw err;
    }

    return Order.findById(order._id);
  }

  async cancelOrder(userId, orderId) {
    if (!mongoose.isValidObjectId(orderId)) throw new NotFoundError('Order');
    const order = await Order.findOneAndUpdate(
      { _id: orderId, userId, status: 'PENDING' },
      { $set: { status: 'CANCELLED', cancelledAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!order) {
      const exists = await Order.exists({ _id: orderId, userId });
      if (!exists) throw new NotFoundError('Order');
      throw new ConflictError('শুধু অপেক্ষমাণ অর্ডার বাতিল করা যায়');
    }
    return order;
  }

  async listOrders(userId, { status, limit = 50 } = {}) {
    const filter = { userId };
    if (status) filter.status = status;
    return Order.find(filter).sort({ placedAt: -1 }).limit(Math.min(limit, 200)).lean();
  }

  /**
   * Fill queued orders once today's session has a fresh price. Called by the
   * worker every minute while the market is open.
   */
  async processPendingOrders(now = new Date()) {
    if (!marketHours.isMarketOpen(now)) return { filled: 0, rejected: 0, waiting: 0 };
    const pending = await Order.find({ status: 'PENDING' }).sort({ placedAt: 1 }).limit(500);
    const result = { filled: 0, rejected: 0, waiting: 0 };

    for (const order of pending) {
      try {
        const latest = await priceService.latestPrice(order.stockId);
        if (!config.market.alwaysOpen && !priceService.isFreshForSession(latest, now)) {
          result.waiting += 1;
          continue;
        }
        const price = executablePrice(latest);
        if (!price) {
          result.waiting += 1;
          continue;
        }
        const done = await this.fillOrder(order._id, price, latest, now);
        const ok = done.status === 'FILLED';
        result[ok ? 'filled' : 'rejected'] += 1;
        await Notification.create({
          userId: order.userId,
          type: ok ? 'ORDER_FILLED' : 'ORDER_REJECTED',
          title: ok ? 'অর্ডার পূরণ হয়েছে' : 'অর্ডার বাতিল হয়েছে',
          body: ok
            ? `${order.quantity}টি ${order.stockCode} ${order.side === 'BUY' ? 'কেনা' : 'বেচা'} হয়েছে ৳${done.fillPrice}-এ`
            : `${order.stockCode}: ${REJECT[done.rejectReason] || done.rejectReason}`,
          data: { orderId: String(order._id) },
        });
      } catch (err) {
        if (err instanceof ConflictError) continue; // cancelled meanwhile
        logger.error(`Failed to process pending order ${order._id}: ${err.message}`);
      }
    }
    return result;
  }
}

module.exports = new OrderService();
module.exports.quote = quote;
module.exports.REJECT = REJECT;
