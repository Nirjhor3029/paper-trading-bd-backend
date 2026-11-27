const { round2 } = require('../utils/money');
const { changePercent } = require('../services/priceService');

class HoldingDTO {
  static toHoldingResponse(holding, latestPrice) {
    const costBasis = holding.costBasis > 0 ? holding.costBasis : holding.avgBuyPrice * holding.quantity;
    const ltp = latestPrice ? latestPrice.ltp : null;
    const currentValue = ltp != null ? round2(holding.quantity * ltp) : null;
    const pnl = currentValue != null ? round2(currentValue - costBasis) : null;
    return {
      stockCode: holding.stockCode,
      quantity: holding.quantity,
      avgBuyPrice: round2(holding.avgBuyPrice),
      currentPrice: ltp,
      change: latestPrice ? latestPrice.change : null,
      changePercent: latestPrice ? changePercent(latestPrice) : null,
      investedValue: round2(costBasis),
      currentValue,
      pnl,
      pnlPercent: pnl != null && costBasis > 0 ? (pnl / costBasis * 100).toFixed(2) : null,
      realizedPnL: round2(holding.realizedPnL || 0),
    };
  }
}

module.exports = HoldingDTO;
