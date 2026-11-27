/**
 * Run the API against a throwaway in-memory MongoDB replica set filled with
 * SAMPLE data (not real DSE prices). Useful when MongoDB is not installed.
 *
 *   pnpm dev:memory                       # market follows real Dhaka hours
 *   MARKET_ALWAYS_OPEN=true pnpm dev:memory   # orders fill at any time
 *
 * Data lives in .devdata/ so it survives restarts. Delete the folder to reseed.
 */
const path = require('path');
const fs = require('fs');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const DATA_DIR = path.join(__dirname, '..', '.devdata');

const SAMPLE = [
  ['GP', 'Grameenphone Ltd.', 'Telecommunication', 284.2],
  ['BRACBANK', 'BRAC Bank PLC', 'Bank', 48.9],
  ['SQURPHARMA', 'Square Pharmaceuticals PLC', 'Pharmaceuticals & Chemicals', 215.8],
  ['BATASHOE', 'Bata Shoe Company (BD) Ltd.', 'Tannery Industries', 813.5],
  ['WALTONHIL', 'Walton Hi-Tech Industries PLC', 'Engineering', 612.4],
  ['RENATA', 'Renata PLC', 'Pharmaceuticals & Chemicals', 685.0],
  ['BEXIMCO', 'Bangladesh Export Import Co. Ltd.', 'Miscellaneous', 115.6],
  ['DUTCHBANGL', 'Dutch-Bangla Bank PLC', 'Bank', 56.3],
  ['CITYBANK', 'The City Bank PLC', 'Bank', 21.4],
  ['MARICO', 'Marico Bangladesh Ltd.', 'Pharmaceuticals & Chemicals', 2410.0],
  ['OLYMPIC', 'Olympic Industries Ltd.', 'Food & Allied', 162.3],
  ['BSRMLTD', 'BSRM Ltd.', 'Engineering', 88.7],
  ['LHB', 'LafargeHolcim Bangladesh PLC', 'Cement', 58.1],
  ['TITASGAS', 'Titas Gas T&D PLC', 'Fuel & Power', 24.6],
  ['SUMMITPOWER', 'Summit Power Ltd.', 'Fuel & Power', 17.9],
  ['ISLAMIBANK', 'Islami Bank Bangladesh PLC', 'Bank', 32.5],
  ['BXPHARMA', 'Beximco Pharmaceuticals Ltd.', 'Pharmaceuticals & Chemicals', 98.4],
  ['UPGDCL', 'United Power Generation & Distribution Co. Ltd.', 'Fuel & Power', 132.9],
  ['ACI', 'ACI Ltd.', 'Pharmaceuticals & Chemicals', 205.7],
  ['PRIMEBANK', 'Prime Bank PLC', 'Bank', 22.8],
];

const round = (v) => Math.round(v * 10) / 10;
let seedState = 42;
const rand = () => {
  seedState = (seedState * 1103515245 + 12345) % 2147483648;
  return seedState / 2147483648;
};

async function seed(mongoose) {
  /* eslint-disable global-require */
  const StockMetadata = require('../src/models/StockMetadata');
  const StockPrice = require('../src/models/StockPrice');
  const MarketIndex = require('../src/models/MarketIndex');
  const IntradayTick = require('../src/models/IntradayTick');
  const marketHours = require('../src/utils/marketHours');
  /* eslint-enable global-require */

  if (await StockMetadata.countDocuments()) return false;
  const now = new Date();
  const today = marketHours.bdDayStart(now);

  // Trading days for the last ~200 calendar days, oldest first.
  const days = [];
  for (let i = 200; i >= 0; i -= 1) {
    const d = new Date(today.getTime() - i * 86400000);
    if ([0, 1, 2, 3, 4].includes(d.getUTCDay())) days.push(d);
  }

  for (const [code, name, sector, target] of SAMPLE) {
    const meta = await StockMetadata.create({ code, name, sector, isActive: true });
    // Walk backwards from today's target so the latest price matches the table.
    const closes = [target];
    for (let i = 1; i < days.length; i += 1) closes.unshift(round(closes[0] / (1 + (rand() - 0.49) * 0.04)) || target);
    const rows = days.map((d, i) => {
      const ltp = closes[i];
      const ycp = i ? closes[i - 1] : ltp;
      const high = round(Math.max(ltp, ycp) * (1 + rand() * 0.015));
      const low = round(Math.min(ltp, ycp) * (1 - rand() * 0.015));
      const volume = Math.round(20000 + rand() * 900000);
      return {
        stockId: meta._id, date: d, open: 0, ltp, close: ltp, ycp, high, low,
        change: round(ltp - ycp), volume, trade: Math.round(volume / 150),
        value: Math.round((ltp * volume) / 10000) / 100, scrapedAt: new Date(d.getTime() + 8 * 3600000),
      };
    });
    rows[rows.length - 1].scrapedAt = now;
    await StockPrice.insertMany(rows);

    // Intraday ticks for the 1D chart: one every 5 minutes, 10:00 to 14:30.
    const last = rows[rows.length - 1];
    const ticks = [];
    let p = last.ycp;
    for (let m = 0; m <= 270; m += 5) {
      p = round(p + (last.ltp - p) * 0.08 + (rand() - 0.5) * last.ltp * 0.003);
      ticks.push({ stockId: meta._id, date: today, ts: new Date(today.getTime() + (4 * 60 + m) * 60000), ltp: p, volume: 0 });
    }
    ticks[ticks.length - 1].ltp = last.ltp;
    await IntradayTick.insertMany(ticks);
  }

  await MarketIndex.insertMany([
    { name: 'DSEX', date: today, value: 5214.36, change: 18.42, changePercent: 0.35 },
    { name: 'DSES', date: today, value: 1142.08, change: 3.11, changePercent: 0.27 },
    { name: 'DS30', date: today, value: 1921.55, change: -2.4, changePercent: -0.12 },
  ]);
  return mongoose.connection.name;
}

(async () => {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    instanceOpts: [{ dbPath: DATA_DIR, port: 27027 }],
  });
  process.env.MONGODB_URI = replSet.getUri('dse_dev');
  // eslint-disable-next-line global-require
  const mongoose = require('mongoose');
  await mongoose.connect(process.env.MONGODB_URI);
  const seeded = await seed(mongoose);
  // eslint-disable-next-line no-console
  console.log(seeded ? '[dev-memory] seeded SAMPLE stocks (not real DSE data)' : '[dev-memory] using existing .devdata');
  await mongoose.disconnect();

  const stop = async () => {
    await replSet.stop({ doCleanup: false });
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  // eslint-disable-next-line global-require
  require('../server');
})().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('[dev-memory] failed:', err);
  process.exit(1);
});
