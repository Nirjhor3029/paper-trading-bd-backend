const mongoose = require('mongoose');
const PriceAlert = require('../models/PriceAlert');
const Notification = require('../models/Notification');
const priceService = require('./priceService');
const { executablePrice } = require('./priceService');
const { NotFoundError, BadRequestError } = require('../utils/errors');

const MAX_ACTIVE = 20;

class AlertService {
  async list(userId) {
    return PriceAlert.find({ userId }).sort({ createdAt: -1 }).lean();
  }

  async create(userId, { stockCode, targetPrice, direction }) {
    const stock = await priceService.getStockByCode(stockCode);
    if (await PriceAlert.countDocuments({ userId, isActive: true }) >= MAX_ACTIVE) {
      throw new BadRequestError(`একসাথে সর্বোচ্চ ${MAX_ACTIVE}টা অ্যালার্ট চালু রাখা যায়`);
    }
    return PriceAlert.create({
      userId, stockCode: stock.code, stockId: stock._id, targetPrice, direction,
    });
  }

  async remove(userId, alertId) {
    if (!mongoose.isValidObjectId(alertId)) throw new NotFoundError('Alert');
    const deleted = await PriceAlert.findOneAndDelete({ _id: alertId, userId });
    if (!deleted) throw new NotFoundError('Alert');
  }

  /** Trigger alerts whose target the latest price has crossed. */
  async checkAlerts(now = new Date()) {
    const alerts = await PriceAlert.find({ isActive: true, isTriggered: false }).lean();
    if (!alerts.length) return { triggered: 0 };
    const priceMap = await priceService.latestPriceMap([...new Set(alerts.map((a) => String(a.stockId)))]
      .map((id) => new mongoose.Types.ObjectId(id)));

    let triggered = 0;
    for (const a of alerts) {
      const price = executablePrice(priceMap.get(String(a.stockId)));
      if (!price) continue;
      const hit = a.direction === 'ABOVE' ? price >= a.targetPrice : price <= a.targetPrice;
      if (!hit) continue;
      const res = await PriceAlert.updateOne(
        { _id: a._id, isTriggered: false },
        { $set: { isTriggered: true, isActive: false, triggeredAt: now, triggeredPrice: price } },
      );
      if (res.modifiedCount !== 1) continue;
      triggered += 1;
      await Notification.create({
        userId: a.userId,
        type: 'PRICE_ALERT',
        title: `${a.stockCode} ৳${price}`,
        body: `${a.stockCode}-এর দাম ৳${a.targetPrice}-এর ${a.direction === 'ABOVE' ? 'উপরে উঠেছে' : 'নিচে নেমেছে'}`,
        data: { stockCode: a.stockCode, alertId: String(a._id) },
      });
    }
    return { triggered };
  }

  async notifications(userId, limit = 50) {
    return Notification.find({ userId }).sort({ createdAt: -1 }).limit(Math.min(limit, 100)).lean();
  }

  async markAllRead(userId) {
    await Notification.updateMany({ userId, readAt: null }, { $set: { readAt: new Date() } });
  }
}

module.exports = new AlertService();
