const config = require('../config');
const Wallet = require('../models/Wallet');
const Holding = require('../models/Holding');
const Order = require('../models/Order');
const Transaction = require('../models/Transaction');
const User = require('../models/User');
const PortfolioSnapshot = require('../models/PortfolioSnapshot');
const LeaderboardEntry = require('../models/LeaderboardEntry');
const StockMetadata = require('../models/StockMetadata');
const priceService = require('./priceService');
const { executablePrice, changePercent } = require('./priceService');
const { runInTransaction } = require('../utils/transaction');
const { round2, pct } = require('../utils/money');
const { BadRequestError, NotFoundError } = require('../utils/errors');

class PortfolioService {
  /** Current market value of every user's portfolio, keyed by userId string. */
  async valueAll() {
    const [wallets, holdings, priceMap] = await Promise.all([
      Wallet.find({}).lean(),
      Holding.find({ quantity: { $gt: 0 } }).lean(),
      priceService.latestPriceMap(),
    ]);
    const holdingsValue = new Map();
    for (const h of holdings) {
      const price = executablePrice(priceMap.get(String(h.stockId))) || h.avgBuyPrice || 0;
      const key = String(h.userId);
      holdingsValue.set(key, (holdingsValue.get(key) || 0) + price * h.quantity);
    }
    return wallets.map((w) => {
      const hv = round2(holdingsValue.get(String(w.userId)) || 0);
      return {
        userId: w.userId,
        cash: round2(w.balance),
        holdingsValue: hv,
        totalValue: round2(w.balance + hv),
        startingCapital: w.totalDeposited || config.trading.startingCapital,
      };
    });
  }

  async getPortfolio(userId) {
    const wallet = await Wallet.findOne({ userId }).lean();
    if (!wallet) throw new NotFoundError('Wallet');

    const holdings = await Holding.find({ userId, quantity: { $gt: 0 } }).sort({ stockCode: 1 }).lean();
    const stockIds = holdings.map((h) => h.stockId);
    const [priceMap, metas, pendingOrders, rankEntry] = await Promise.all([
      priceService.latestPriceMap(stockIds),
      StockMetadata.find({ _id: { $in: stockIds } }).lean(),
      Order.countDocuments({ userId, status: 'PENDING' }),
      LeaderboardEntry.findOne({ period: 'all', userId }).lean(),
    ]);
    const metaMap = new Map(metas.map((m) => [String(m._id), m]));

    let holdingsValue = 0;
    let invested = 0;
    let dayPnL = 0;
    let realizedPnL = 0;
    const sectorValue = new Map();

    const items = holdings.map((h) => {
      const p = priceMap.get(String(h.stockId));
      const meta = metaMap.get(String(h.stockId)) || {};
      const ltp = executablePrice(p) || h.avgBuyPrice;
      const costBasis = h.costBasis != null && h.costBasis > 0 ? h.costBasis : h.avgBuyPrice * h.quantity;
      const marketValue = round2(ltp * h.quantity);
      const unrealized = round2(marketValue - costBasis);
      const dayChange = p ? round2((p.change || 0) * h.quantity) : 0;

      holdingsValue += marketValue;
      invested += costBasis;
      dayPnL += dayChange;
      realizedPnL += h.realizedPnL || 0;
      const sector = meta.sector || 'Unknown';
      sectorValue.set(sector, (sectorValue.get(sector) || 0) + marketValue);

      return {
        stockCode: h.stockCode,
        name: meta.name || h.stockCode,
        sector,
        quantity: h.quantity,
        avgBuyPrice: round2(h.avgBuyPrice),
        costBasis: round2(costBasis),
        ltp,
        change: p ? round2(p.change || 0) : 0,
        changePercent: changePercent(p),
        marketValue,
        unrealizedPnL: unrealized,
        unrealizedPnLPercent: pct(unrealized, costBasis),
        dayChange,
        realizedPnL: round2(h.realizedPnL || 0),
      };
    });

    holdingsValue = round2(holdingsValue);
    const cash = round2(wallet.balance);
    const totalValue = round2(cash + holdingsValue);
    const startingCapital = wallet.totalDeposited || config.trading.startingCapital;
    const totalReturn = round2(totalValue - startingCapital);

    const allocation = [...sectorValue.entries()]
      .map(([sector, value]) => ({ sector, value: round2(value), percent: pct(value, totalValue) }))
      .sort((a, b) => b.value - a.value);
    allocation.push({ sector: 'CASH', value: cash, percent: pct(cash, totalValue) });

    return {
      summary: {
        cash,
        holdingsValue,
        totalValue,
        invested: round2(invested),
        unrealizedPnL: round2(holdingsValue - invested),
        realizedPnL: round2(realizedPnL),
        dayPnL: round2(dayPnL),
        startingCapital,
        totalReturn,
        totalReturnPercent: pct(totalReturn, startingCapital),
        totalFeesPaid: round2(wallet.totalFeesPaid || 0),
        pendingOrders,
        rank: rankEntry ? rankEntry.rank : null,
      },
      allocation,
      holdings: items,
    };
  }

  /** Start over with fresh capital. Allowed once per cooldown period. */
  async resetPortfolio(userId, now = new Date()) {
    const user = await User.findById(userId);
    if (!user) throw new NotFoundError('User');
    const cooldownMs = config.trading.resetCooldownDays * 24 * 3600 * 1000;
    if (user.lastResetAt && now - user.lastResetAt < cooldownMs) {
      const next = new Date(user.lastResetAt.getTime() + cooldownMs);
      throw new BadRequestError(`পোর্টফোলিও আবার রিসেট করা যাবে ${next.toISOString().slice(0, 10)} তারিখের পর`);
    }

    const capital = config.trading.startingCapital;
    await runInTransaction(async (session) => {
      const opts = { session };
      const wallet = await Wallet.findOne({ userId }).session(session);
      const before = wallet ? wallet.balance : 0;
      await Order.updateMany({ userId, status: 'PENDING' }, { $set: { status: 'CANCELLED', cancelledAt: now } }, opts);
      await Holding.deleteMany({ userId }, opts);
      await PortfolioSnapshot.deleteMany({ userId }, opts);
      await Wallet.updateOne(
        { userId },
        {
          $set: {
            balance: capital, lockedBalance: 0, totalDeposited: capital, totalWithdrawn: 0,
            totalBought: 0, totalSold: 0, totalFeesPaid: 0,
          },
        },
        { ...opts, upsert: true },
      );
      await Transaction.create([{
        userId,
        type: 'RESET',
        direction: 'CREDIT',
        amount: capital,
        balanceBefore: before,
        balanceAfter: capital,
        description: 'Portfolio reset',
      }], opts);
      await User.updateOne({ _id: userId }, {
        $set: {
          lastResetAt: now,
          'stats.totalTrades': 0, 'stats.totalBuys': 0, 'stats.totalSells': 0, 'stats.winningSells': 0,
          'stats.totalProfit': 0, 'stats.totalLoss': 0, 'stats.netPnL': 0, 'stats.bestTrade': 0, 'stats.winRate': 0,
        },
      }, opts);
    });
    return this.getPortfolio(userId);
  }
}

module.exports = new PortfolioService();
