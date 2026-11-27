const StockPrice = require('../models/StockPrice');
const StockMetadata = require('../models/StockMetadata');
const { NotFoundError } = require('../utils/errors');
const { round2 } = require('../utils/money');
const marketHours = require('../utils/marketHours');

/** The price an order executes at: LTP, falling back to close, then YCP. */
const executablePrice = (price) => {
  if (!price) return null;
  const candidates = [price.ltp, price.close, price.ycp];
  const p = candidates.find((v) => typeof v === 'number' && v > 0);
  return p ? round2(p) : null;
};

const changePercent = (price) => (price && price.ycp ? round2((price.change / price.ycp) * 100) : 0);

class PriceService {
  async getStockByCode(code) {
    const stock = await StockMetadata.findOne({ code: String(code).toUpperCase() }).lean();
    if (!stock) throw new NotFoundError(`Stock ${String(code).toUpperCase()}`);
    return stock;
  }

  async latestPrice(stockId) {
    return StockPrice.findOne({ stockId }).sort({ date: -1, scrapedAt: -1 }).lean();
  }

  /** Map of stockId(string) -> latest price document, in one aggregation. */
  async latestPriceMap(stockIds = null) {
    const pipeline = [];
    if (stockIds) pipeline.push({ $match: { stockId: { $in: stockIds } } });
    pipeline.push(
      { $sort: { stockId: 1, date: -1, scrapedAt: -1 } },
      { $group: { _id: '$stockId', doc: { $first: '$$ROOT' } } },
    );
    const rows = await StockPrice.aggregate(pipeline);
    return new Map(rows.map((r) => [String(r._id), r.doc]));
  }

  /**
   * A price is fresh enough to fill a queued order when it was scraped today
   * after the market opened. Otherwise the order keeps waiting.
   */
  isFreshForSession(price, now = new Date()) {
    if (!price) return false;
    const today = marketHours.bdDayStart(now).getTime();
    if (new Date(price.date).getTime() !== today) return false;
    const scrapedAt = price.scrapedAt ? new Date(price.scrapedAt) : null;
    return Boolean(scrapedAt && scrapedAt >= marketHours.opensAtToday(now));
  }
}

module.exports = new PriceService();
module.exports.executablePrice = executablePrice;
module.exports.changePercent = changePercent;
