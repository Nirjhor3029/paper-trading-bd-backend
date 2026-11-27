const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const app = require('../src/app');
const config = require('../src/config');
const StockMetadata = require('../src/models/StockMetadata');
const StockPrice = require('../src/models/StockPrice');
const marketHours = require('../src/utils/marketHours');
const { resetTransactionSupportCache } = require('../src/utils/transaction');

let replSet;

async function startDb() {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(replSet.getUri());
  resetTransactionSupportCache();
  await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
}

async function stopDb() {
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
}

async function clearDb() {
  const collections = await mongoose.connection.db.collections();
  await Promise.all(collections.map((c) => c.deleteMany({})));
}

/** Insert a stock with one price row for `now`'s BD day. */
async function seedStock({
  code, name, sector = 'Bank', ltp, ycp = ltp, change = round(ltp - ycp), high, low, volume = 1000, value = 1,
  now = new Date(), scrapedAt = now, days = 0,
}) {
  const meta = await StockMetadata.create({ code, name: name || `${code} Ltd`, sector, isActive: true });
  const rows = [];
  for (let i = days; i >= 1; i -= 1) {
    const d = new Date(marketHours.bdDayStart(now).getTime() - i * 86400000);
    rows.push({ stockId: meta._id, date: d, ltp: ycp, close: ycp, ycp, high: ycp, low: ycp, change: 0, volume, scrapedAt: d });
  }
  rows.push({
    stockId: meta._id,
    date: marketHours.bdDayStart(now),
    ltp, close: ltp, ycp, change, high: high || ltp, low: low || ltp, volume, value, trade: 10, scrapedAt,
  });
  await StockPrice.insertMany(rows);
  return meta;
}

async function setPrice(code, ltp, { now = new Date(), scrapedAt = now, ycp } = {}) {
  const meta = await StockMetadata.findOne({ code });
  const day = marketHours.bdDayStart(now);
  const existing = await StockPrice.findOne({ stockId: meta._id, date: day });
  const base = ycp != null ? ycp : (existing ? existing.ycp : ltp);
  await StockPrice.findOneAndUpdate(
    { stockId: meta._id, date: day },
    { $set: { ltp, close: ltp, ycp: base, change: round(ltp - base), high: ltp, low: ltp, scrapedAt } },
    { upsert: true },
  );
}

function round(v) {
  return Math.round(v * 100) / 100;
}

let counter = 0;
async function registerUser(overrides = {}) {
  counter += 1;
  const body = {
    name: overrides.name || `User ${counter}`,
    email: overrides.email || `user${counter}_${Date.now()}@example.com`,
    password: overrides.password || 'secret123',
  };
  const res = await request(app).post('/api/v1/auth/register').send(body);
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { ...res.body.data, email: body.email, password: body.password, auth: `Bearer ${res.body.data.accessToken}` };
}

const api = () => request(app);

const order = (user, body) => api().post('/api/v1/orders').set('Authorization', user.auth).send(body);

/** A Friday (DSE closed) and a Sunday 11:00 Dhaka time (open), relative to a fixed week. */
const FRIDAY_NOON = new Date('2026-11-06T06:00:00Z'); // Fri 12:00 Dhaka
const SUNDAY_10_05 = new Date('2026-11-08T04:05:00Z'); // Sun 10:05 Dhaka
const SUNDAY_11 = new Date('2026-11-08T05:00:00Z'); // Sun 11:00 Dhaka

module.exports = {
  app, api, config, startDb, stopDb, clearDb, seedStock, setPrice, registerUser, order, round,
  FRIDAY_NOON, SUNDAY_10_05, SUNDAY_11,
};
