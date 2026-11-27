const orderService = require('../services/orderService');
const tradeService = require('../services/tradeService');
const TradeDTO = require('../dtos/trade.dto');
const HoldingDTO = require('../dtos/holding.dto');
const ResponseFormatter = require('../utils/response');
const priceService = require('../services/priceService');
const { BadRequestError } = require('../utils/errors');

/**
 * Legacy /api/trades/* endpoints used by the old React Native app.
 * They now go through the same order engine as /api/v1/orders: the price
 * the client sends is ignored and the server fills at the latest LTP.
 */
class TradeController {
  async place(req, res, side) {
    const { stockCode, quantity } = req.body;
    const { order } = await orderService.placeOrder(req.user._id, { stockCode, side, quantity });
    if (order.status === 'REJECTED') {
      throw new BadRequestError(orderService.REJECT[order.rejectReason] || 'Order rejected');
    }
    if (order.status === 'PENDING') {
      return ResponseFormatter.success(res, { orderId: order._id, status: 'PENDING', stockCode: order.stockCode, side, quantity }, 'Market is closed. The order will fill when it opens.', 202);
    }
    const trade = await tradeService.findByOrder(order._id);
    return ResponseFormatter.created(res, TradeDTO.toTradeResponse(trade), `${side === 'BUY' ? 'Buy' : 'Sell'} order executed successfully`);
  }

  async buy(req, res) {
    return this.place(req, res, 'BUY');
  }

  async sell(req, res) {
    return this.place(req, res, 'SELL');
  }

  async getTrades(req, res) {
    const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
    const skip = parseInt(req.query.skip, 10) || 0;
    const { trades, total } = await tradeService.getUserTrades(req.user._id, { limit, skip });
    ResponseFormatter.paginated(res, TradeDTO.toTradesResponse(trades), Math.floor(skip / limit) + 1, limit, total, 'Trades retrieved successfully');
  }

  async getHoldings(req, res) {
    const holdings = await tradeService.getUserHoldings(req.user._id);
    const data = await Promise.all(holdings.map(async (h) => {
      const latestPrice = await priceService.latestPrice(h.stockId);
      return HoldingDTO.toHoldingResponse(h, latestPrice);
    }));
    ResponseFormatter.success(res, data, 'Holdings retrieved successfully');
  }
}

const controller = new TradeController();
module.exports = {
  buy: (req, res) => controller.buy(req, res),
  sell: (req, res) => controller.sell(req, res),
  getTrades: (req, res) => controller.getTrades(req, res),
  getHoldings: (req, res) => controller.getHoldings(req, res),
};
