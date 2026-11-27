const Watchlist = require('../models/Watchlist');
const StockMetadata = require('../models/StockMetadata');
const priceService = require('./priceService');
const { toQuote } = require('./marketService');
const { NotFoundError, ConflictError, BadRequestError } = require('../utils/errors');

const MAX_ITEMS = 100;

class WatchlistService {
  async add(userId, stockCode) {
    const stock = await StockMetadata.findOne({ code: stockCode.toUpperCase() });
    if (!stock) throw new NotFoundError(`Stock ${stockCode.toUpperCase()}`);

    const existing = await Watchlist.findOne({ userId, stockCode: stock.code });
    if (existing) throw new ConflictError('Stock already in watchlist');
    if (await Watchlist.countDocuments({ userId }) >= MAX_ITEMS) {
      throw new BadRequestError(`ওয়াচলিস্টে সর্বোচ্চ ${MAX_ITEMS}টা শেয়ার রাখা যায়`);
    }

    return Watchlist.create({ userId, stockCode: stock.code, stockId: stock._id });
  }

  async remove(userId, stockCode) {
    const item = await Watchlist.findOneAndDelete({ userId, stockCode: stockCode.toUpperCase() });
    if (!item) throw new NotFoundError('Stock in watchlist');
    return item;
  }

  async getAll(userId) {
    return Watchlist.find({ userId }).sort({ addedAt: -1 });
  }

  /** Watchlist with the latest quote for every item. */
  async getWithQuotes(userId) {
    const items = await Watchlist.find({ userId }).sort({ addedAt: -1 }).lean();
    const codes = items.map((i) => i.stockCode);
    const metas = await StockMetadata.find({ code: { $in: codes } }).lean();
    const metaByCode = new Map(metas.map((m) => [m.code, m]));
    const priceMap = await priceService.latestPriceMap(metas.map((m) => m._id));
    return items
      .map((i) => {
        const meta = metaByCode.get(i.stockCode);
        if (!meta) return null;
        return { ...toQuote(meta, priceMap.get(String(meta._id))), addedAt: i.addedAt };
      })
      .filter(Boolean);
  }
}

module.exports = new WatchlistService();
