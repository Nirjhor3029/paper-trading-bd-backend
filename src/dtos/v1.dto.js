const { REJECT } = require('../services/orderService');

const order = (o) => ({
  id: o._id,
  stockCode: o.stockCode,
  side: o.side,
  type: o.type,
  quantity: o.quantity,
  status: o.status,
  quotedPrice: o.quotedPrice,
  fillPrice: o.fillPrice,
  grossAmount: o.grossAmount,
  fee: o.fee,
  netAmount: o.netAmount,
  realizedPnL: o.realizedPnL,
  rejectReason: o.rejectReason,
  rejectMessage: o.rejectReason ? REJECT[o.rejectReason] || o.rejectReason : null,
  placedAt: o.placedAt,
  filledAt: o.filledAt,
  cancelledAt: o.cancelledAt,
});

const trade = (t) => ({
  id: t._id,
  orderId: t.orderId,
  stockCode: t.stockCode,
  side: t.side,
  quantity: t.quantity,
  price: t.price,
  grossAmount: t.grossAmount,
  fee: t.fee,
  netAmount: t.netAmount,
  avgBuyPrice: t.avgBuyPrice,
  realizedPnL: t.realizedPnL,
  realizedPnLPercent: t.realizedPnLPercent,
  executedAt: t.executedAt,
});

const wallet = (w) => (w ? {
  balance: w.balance,
  totalDeposited: w.totalDeposited,
  totalBought: w.totalBought,
  totalSold: w.totalSold,
  totalFeesPaid: w.totalFeesPaid,
  currency: w.currency,
} : null);

const session = (user, tokens) => ({ user: user.toPublic(), ...tokens });

const alert = (a) => ({
  id: a._id,
  stockCode: a.stockCode,
  targetPrice: a.targetPrice,
  direction: a.direction,
  isActive: a.isActive,
  isTriggered: a.isTriggered,
  triggeredAt: a.triggeredAt,
  triggeredPrice: a.triggeredPrice,
  createdAt: a.createdAt,
});

const notification = (n) => ({
  id: n._id,
  type: n.type,
  title: n.title,
  body: n.body,
  data: n.data,
  readAt: n.readAt,
  createdAt: n.createdAt,
});

module.exports = { order, trade, wallet, session, alert, notification };
