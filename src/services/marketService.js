const StockPrice = require('../models/StockPrice');
const StockMetadata = require('../models/StockMetadata');
const MarketIndex = require('../models/MarketIndex');
const IntradayTick = require('../models/IntradayTick');
const Watchlist = require('../models/Watchlist');
const priceService = require('./priceService');
const { changePercent } = require('./priceService');
const marketHours = require('../utils/marketHours');
const { round2 } = require('../utils/money');
const { NotFoundError, BadRequestError } = require('../utils/errors');

const INDEX_NAMES = ['DSEX', 'DSES', 'DS30'];
const RANGE_DAYS = { '1W': 7, '1M': 31, '3M': 92, '6M': 183, '1Y': 366 };
const SORTS = {
  code: { code: 1 },
  ltp: { ltp: -1 },
  change: { changePercent: -1 },
  volume: { volume: -1 },
  value: { value: -1 },
  trade: { trade: -1 },
};

/**
 * DSE circuit breaker band by yesterday's close (DSE price-band rule).
 * Shown to learners as the maximum allowed move for the day.
 */
const circuitPercent = (ycp) => {
  if (!ycp || ycp <= 200) return 10;
  if (ycp <= 500) return 8.75;
  if (ycp <= 1000) return 7.5;
  if (ycp <= 2000) return 6.25;
  if (ycp <= 5000) return 5;
  return 3.75;
};

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const toQuote = (meta, p) => ({
  code: meta.code,
  name: meta.name || meta.code,
  sector: meta.sector || 'Unknown',
  ltp: p ? round2(p.ltp || p.close || p.ycp || 0) : null,
  open: p && p.open ? round2(p.open) : null,
  high: p ? round2(p.high || 0) : null,
  low: p ? round2(p.low || 0) : null,
  ycp: p ? round2(p.ycp || 0) : null,
  change: p ? round2(p.change || 0) : null,
  changePercent: changePercent(p),
  volume: p ? p.volume || 0 : 0,
  value: p ? round2(p.value || 0) : 0,
  trade: p ? p.trade || 0 : 0,
  date: p ? p.date : null,
  updatedAt: p ? p.scrapedAt || p.updatedAt || null : null,
});

class MarketService {
  /** Latest quote for every active stock, joined with metadata. */
  async allQuotes() {
    const [metas, priceMap] = await Promise.all([
      StockMetadata.find({ isActive: { $ne: false } }).lean(),
      priceService.latestPriceMap(),
    ]);
    return metas.map((m) => toQuote(m, priceMap.get(String(m._id)))).filter((q) => q.ltp !== null);
  }

  async listStocks({ q, sector, sort = 'code', order, filter, limit = 50, offset = 0 } = {}) {
    let rows = await this.allQuotes();
    if (q) {
      const re = new RegExp(escapeRegex(String(q).trim()), 'i');
      rows = rows.filter((r) => re.test(r.code) || re.test(r.name));
    }
    if (sector) rows = rows.filter((r) => r.sector.toLowerCase() === String(sector).toLowerCase());
    if (filter === 'gainers') rows = rows.filter((r) => r.change > 0);
    if (filter === 'losers') rows = rows.filter((r) => r.change < 0);

    const key = SORTS[sort] ? Object.keys(SORTS[sort])[0] : 'code';
    let dir = SORTS[sort] ? Object.values(SORTS[sort])[0] : 1;
    if (order === 'asc') dir = 1;
    if (order === 'desc') dir = -1;
    if (filter === 'losers' && sort === 'change' && !order) dir = 1;
    rows.sort((a, b) => {
      const av = a[key];
      const bv = b[key];
      if (typeof av === 'string') return dir * av.localeCompare(bv);
      return dir * ((av || 0) - (bv || 0));
    });

    const total = rows.length;
    const lim = Math.min(Math.max(Number(limit) || 50, 1), 500);
    const off = Math.max(Number(offset) || 0, 0);
    return { items: rows.slice(off, off + lim), total, limit: lim, offset: off };
  }

  async sectors() {
    const rows = await StockMetadata.aggregate([
      { $match: { isActive: { $ne: false } } },
      { $group: { _id: '$sector', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]);
    return rows.map((r) => ({ sector: r._id || 'Unknown', count: r.count }));
  }

  async stockDetail(code, userId = null) {
    const meta = await StockMetadata.findOne({ code: String(code).toUpperCase() }).lean();
    if (!meta) throw new NotFoundError(`Stock ${String(code).toUpperCase()}`);
    const latest = await priceService.latestPrice(meta._id);

    const yearAgo = new Date(Date.now() - 366 * 86400000);
    const [range, avgVol, inWatchlist] = await Promise.all([
      StockPrice.aggregate([
        { $match: { stockId: meta._id, date: { $gte: yearAgo } } },
        { $group: { _id: null, high: { $max: '$high' }, low: { $min: { $cond: [{ $gt: ['$low', 0] }, '$low', null] } } } },
      ]),
      StockPrice.aggregate([
        { $match: { stockId: meta._id } },
        { $sort: { date: -1 } },
        { $limit: 30 },
        { $group: { _id: null, avg: { $avg: '$volume' } } },
      ]),
      userId ? Watchlist.exists({ userId, stockCode: meta.code }) : null,
    ]);

    const ycp = latest ? latest.ycp : 0;
    const band = circuitPercent(ycp);
    return {
      ...toQuote(meta, latest),
      category: meta.category || null,
      week52High: range[0] ? round2(range[0].high || 0) : null,
      week52Low: range[0] && range[0].low != null ? round2(range[0].low) : null,
      avgVolume30d: avgVol[0] ? Math.round(avgVol[0].avg) : 0,
      circuit: ycp ? {
        percent: band,
        upper: round2(ycp * (1 + band / 100)),
        lower: round2(ycp * (1 - band / 100)),
      } : null,
      inWatchlist: Boolean(inWatchlist),
      market: marketHours.status(),
    };
  }

  /**
   * Chart data. 1D uses intraday ticks of the latest session; longer ranges
   * use daily rows. `o` falls back to YCP because DSE's scroll page has no open.
   */
  async candles(code, range = '1M') {
    const meta = await StockMetadata.findOne({ code: String(code).toUpperCase() }).lean();
    if (!meta) throw new NotFoundError(`Stock ${String(code).toUpperCase()}`);

    if (range === '1D') {
      const lastTick = await IntradayTick.findOne({ stockId: meta._id }).sort({ ts: -1 }).lean();
      if (!lastTick) return { range, interval: 'tick', points: [] };
      const ticks = await IntradayTick.find({ stockId: meta._id, date: lastTick.date }).sort({ ts: 1 }).lean();
      return {
        range,
        interval: 'tick',
        date: lastTick.date,
        points: ticks.map((t) => ({ t: t.ts, c: round2(t.ltp), v: t.volume || 0 })),
      };
    }

    const days = RANGE_DAYS[range];
    if (!days) throw new BadRequestError('range must be one of 1D, 1W, 1M, 3M, 6M, 1Y');
    const since = new Date(Date.now() - days * 86400000);
    const rows = await StockPrice.find({ stockId: meta._id, date: { $gte: since } }).sort({ date: 1 }).lean();
    return {
      range,
      interval: 'day',
      points: rows.map((r) => ({
        t: r.date,
        o: round2(r.open || r.ycp || r.ltp),
        h: round2(r.high || r.ltp),
        l: round2(r.low || r.ltp),
        c: round2(r.ltp || r.close),
        v: r.volume || 0,
      })),
    };
  }

  async indices() {
    const rows = await MarketIndex.aggregate([
      { $match: { name: { $in: INDEX_NAMES } } },
      { $sort: { name: 1, date: -1, scrapedAt: -1 } },
      { $group: { _id: '$name', doc: { $first: '$$ROOT' } } },
    ]);
    const byName = new Map(rows.map((r) => [r._id, r.doc]));
    return INDEX_NAMES.map((name) => {
      const d = byName.get(name);
      return d ? {
        name,
        value: round2(d.value),
        change: round2(d.change || 0),
        changePercent: round2(d.changePercent || 0),
        date: d.date,
        updatedAt: d.scrapedAt,
      } : { name, value: null, change: null, changePercent: null, date: null, updatedAt: null };
    });
  }

  async summary() {
    const quotes = await this.allQuotes();
    const latestDate = quotes.reduce((max, q) => (q.date && (!max || q.date > max) ? q.date : max), null);
    const today = latestDate ? quotes.filter((q) => q.date && q.date.getTime() === latestDate.getTime()) : [];
    const breadth = {
      advancers: today.filter((q) => q.change > 0).length,
      decliners: today.filter((q) => q.change < 0).length,
      unchanged: today.filter((q) => q.change === 0).length,
    };
    const by = (key, dir = -1) => [...today].sort((a, b) => dir * ((a[key] || 0) - (b[key] || 0))).slice(0, 5);
    const lastUpdated = today.reduce((max, q) => (q.updatedAt && (!max || q.updatedAt > max) ? q.updatedAt : max), null);

    return {
      status: marketHours.status(),
      indices: await this.indices(),
      tradingDate: latestDate,
      lastUpdated,
      breadth,
      turnoverMn: round2(today.reduce((s, q) => s + (q.value || 0), 0)),
      totalVolume: today.reduce((s, q) => s + (q.volume || 0), 0),
      totalTrades: today.reduce((s, q) => s + (q.trade || 0), 0),
      topGainers: by('changePercent', -1).filter((q) => q.change > 0),
      topLosers: by('changePercent', 1).filter((q) => q.change < 0),
      mostActive: by('value', -1),
    };
  }
}

module.exports = new MarketService();
module.exports.circuitPercent = circuitPercent;
module.exports.toQuote = toQuote;
