const User = require('../models/User');
const LeaderboardEntry = require('../models/LeaderboardEntry');
const PortfolioSnapshot = require('../models/PortfolioSnapshot');
const portfolioService = require('./portfolioService');
const marketHours = require('../utils/marketHours');
const { round2, pct } = require('../utils/money');

const PERIODS = ['week', 'month', 'all'];
const STALE_MS = 10 * 60 * 1000;
const MIN_REBUILD_MS = 30 * 1000;

/**
 * Leaderboard ranks by return %, so everyone competes on the same footing.
 * Rows are precomputed by the worker; reads never scan every portfolio.
 */
class LeaderboardService {
  async compute(now = new Date()) {
    const values = await portfolioService.valueAll();
    const users = await User.find({ isActive: true }, { name: 1, avatar: 1, stats: 1, lastResetAt: 1 }).lean();
    const userMap = new Map(users.map((u) => [String(u._id), u]));
    const rows = values.filter((v) => userMap.has(String(v.userId)));

    // Record today's value so later periods have a starting point.
    const today = marketHours.bdDayStart(now);
    if (rows.length) {
      await PortfolioSnapshot.bulkWrite(rows.map((r) => ({
        updateOne: {
          filter: { userId: r.userId, date: today },
          update: { $set: { value: r.totalValue } },
          upsert: true,
        },
      })));
    }

    for (const period of PERIODS) {
      const start = marketHours.periodStart(period, now);
      const baseMap = new Map();
      if (start) {
        const bases = await PortfolioSnapshot.aggregate([
          { $match: { date: { $lt: start } } },
          { $sort: { userId: 1, date: -1 } },
          { $group: { _id: '$userId', value: { $first: '$value' }, date: { $first: '$date' } } },
        ]);
        for (const b of bases) baseMap.set(String(b._id), b);
      }

      const ranked = rows.map((r) => {
        const user = userMap.get(String(r.userId));
        let base = r.startingCapital;
        const snap = baseMap.get(String(r.userId));
        // A reset after the snapshot means the user restarted from fresh capital.
        if (snap && !(user.lastResetAt && user.lastResetAt > snap.date)) base = snap.value;
        const pnl = round2(r.totalValue - base);
        return {
          period,
          userId: r.userId,
          name: user.name,
          avatar: user.avatar || null,
          totalValue: r.totalValue,
          baseValue: round2(base),
          pnl,
          returnPct: pct(pnl, base),
          totalTrades: (user.stats && user.stats.totalTrades) || 0,
          computedAt: now,
        };
      }).sort((a, b) => b.returnPct - a.returnPct || b.totalValue - a.totalValue || String(a.userId).localeCompare(String(b.userId)));

      ranked.forEach((row, i) => { row.rank = i + 1; });

      await LeaderboardEntry.deleteMany({ period });
      if (ranked.length) await LeaderboardEntry.insertMany(ranked);
    }
    return { users: rows.length, computedAt: now };
  }

  async ensureFresh(now = new Date()) {
    const latest = await LeaderboardEntry.findOne({}, { computedAt: 1 }).sort({ computedAt: -1 }).lean();
    if (!latest || now - latest.computedAt > STALE_MS) await this.compute(now);
  }

  async getLeaderboard(period = 'all', { limit = 50, offset = 0 } = {}) {
    if (!PERIODS.includes(period)) period = 'all';
    await this.ensureFresh();
    const [items, total] = await Promise.all([
      LeaderboardEntry.find({ period }).sort({ rank: 1 }).skip(offset).limit(Math.min(limit, 200)).lean(),
      LeaderboardEntry.countDocuments({ period }),
    ]);
    const computedAt = items[0] ? items[0].computedAt : null;
    return { items: items.map(this.toDto), total, period, computedAt };
  }

  async getMyRank(userId, period = 'all') {
    if (!PERIODS.includes(period)) period = 'all';
    await this.ensureFresh();
    let me = await LeaderboardEntry.findOne({ period, userId }).lean();
    if (!me) {
      // A brand-new user is not in the last snapshot yet. Rebuild, but at most
      // twice a minute so new sign-ups cannot hammer the database.
      const latest = await LeaderboardEntry.findOne({}, { computedAt: 1 }).sort({ computedAt: -1 }).lean();
      if (!latest || Date.now() - latest.computedAt > MIN_REBUILD_MS) {
        await this.compute();
        me = await LeaderboardEntry.findOne({ period, userId }).lean();
      }
    }
    if (!me) return null;
    const total = await LeaderboardEntry.countDocuments({ period });
    const ahead = me.rank > 1
      ? await LeaderboardEntry.findOne({ period, rank: me.rank - 1 }).lean()
      : null;
    return {
      ...this.toDto(me),
      total,
      nextRankReturnPct: ahead ? ahead.returnPct : null,
    };
  }

  toDto(e) {
    return {
      rank: e.rank,
      userId: e.userId,
      name: e.name,
      avatar: e.avatar,
      totalValue: e.totalValue,
      pnl: e.pnl,
      returnPct: e.returnPct,
      totalTrades: e.totalTrades,
    };
  }
}

module.exports = new LeaderboardService();
module.exports.PERIODS = PERIODS;
