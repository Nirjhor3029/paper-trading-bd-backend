const cron = require('node-cron');
const orderService = require('../services/orderService');
const leaderboardService = require('../services/leaderboardService');
const alertService = require('../services/alertService');
const marketHours = require('../utils/marketHours');
const logger = require('../utils/logger');

/**
 * Background jobs. Runs inside the API process; on a multi-instance deploy
 * set WORKER_ENABLED=false on all but one instance.
 *  - every minute while the market is open: fill queued orders, check alerts
 *  - every 5 minutes: rebuild the leaderboard and today's portfolio snapshots
 */
const running = new Set();
const guard = (name, fn) => async () => {
  if (running.has(name)) return;
  running.add(name);
  try {
    await fn();
  } catch (err) {
    logger.error(`[worker:${name}] ${err.message}`);
  } finally {
    running.delete(name);
  }
};

const tasks = [];

function startWorker() {
  tasks.push(cron.schedule('* * * * *', guard('orders', async () => {
    if (!marketHours.isMarketOpen()) return;
    const r = await orderService.processPendingOrders();
    if (r.filled || r.rejected) logger.info(`[worker:orders] filled=${r.filled} rejected=${r.rejected} waiting=${r.waiting}`);
    const a = await alertService.checkAlerts();
    if (a.triggered) logger.info(`[worker:alerts] triggered=${a.triggered}`);
  })));

  tasks.push(cron.schedule('*/5 * * * *', guard('leaderboard', async () => {
    await leaderboardService.compute();
  })));

  logger.info('Background worker started (orders, alerts, leaderboard)');
}

function stopWorker() {
  tasks.splice(0).forEach((t) => t.stop());
}

module.exports = { startWorker, stopWorker };
