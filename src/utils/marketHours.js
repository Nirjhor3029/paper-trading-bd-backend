const config = require('../config');

/**
 * DSE market calendar helpers. Dhaka is UTC+6 with no daylight saving, so a
 * fixed offset is exact. A "BD day" is stored as midnight UTC of the Dhaka
 * calendar date, matching how the scraper keys StockPrice.date.
 */
const OFFSET_MS = () => config.market.timezoneOffsetMinutes * 60 * 1000;

const parseHM = (hm) => {
  const [h, m] = hm.split(':').map(Number);
  return h * 60 + m;
};

/** Shift a real instant into "Dhaka wall clock read with UTC getters". */
const toBD = (date) => new Date(date.getTime() + OFFSET_MS());

/** Midnight UTC of the Dhaka calendar date for `date`. */
const bdDayStart = (date = new Date()) => {
  const bd = toBD(date);
  return new Date(Date.UTC(bd.getUTCFullYear(), bd.getUTCMonth(), bd.getUTCDate()));
};

const isoDay = (bdDay) => bdDay.toISOString().slice(0, 10);

/** Real instant for a Dhaka wall-clock time on the given BD day. */
const bdTimeOn = (bdDay, minutes) => new Date(bdDay.getTime() + minutes * 60000 - OFFSET_MS());

const isTradingDay = (date = new Date()) => {
  const day = bdDayStart(date);
  return config.market.tradingDays.includes(day.getUTCDay()) && !config.market.holidays.includes(isoDay(day));
};

const minutesOfDayBD = (date) => {
  const bd = toBD(date);
  return bd.getUTCHours() * 60 + bd.getUTCMinutes();
};

const isMarketOpen = (date = new Date()) => {
  if (config.market.alwaysOpen) return true;
  if (!isTradingDay(date)) return false;
  const m = minutesOfDayBD(date);
  return m >= parseHM(config.market.openTime) && m < parseHM(config.market.closeTime);
};

/** Next instant the market opens, strictly after `date` if it is open now. */
const nextOpen = (date = new Date()) => {
  const openMin = parseHM(config.market.openTime);
  let day = bdDayStart(date);
  for (let i = 0; i < 30; i += 1) {
    const candidate = bdTimeOn(day, openMin);
    if (candidate > date && isTradingDay(candidate)) return candidate;
    day = new Date(day.getTime() + 24 * 3600 * 1000);
  }
  return null;
};

const closesAt = (date = new Date()) => bdTimeOn(bdDayStart(date), parseHM(config.market.closeTime));
const opensAtToday = (date = new Date()) => bdTimeOn(bdDayStart(date), parseHM(config.market.openTime));

const status = (date = new Date()) => {
  const open = isMarketOpen(date);
  return {
    isOpen: open,
    isTradingDay: isTradingDay(date),
    now: date.toISOString(),
    opensAt: open ? opensAtToday(date).toISOString() : (nextOpen(date) || null)?.toISOString() ?? null,
    closesAt: open ? closesAt(date).toISOString() : null,
    timezone: 'Asia/Dhaka',
    hours: `${config.market.openTime}-${config.market.closeTime}`,
  };
};

/** Start of a leaderboard period, as a BD day. Week starts on Sunday (first trading day). */
const periodStart = (period, date = new Date()) => {
  const day = bdDayStart(date);
  if (period === 'week') {
    return new Date(day.getTime() - day.getUTCDay() * 24 * 3600 * 1000);
  }
  if (period === 'month') {
    return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 1));
  }
  return null;
};

module.exports = {
  toBD,
  bdDayStart,
  isoDay,
  isTradingDay,
  isMarketOpen,
  nextOpen,
  opensAtToday,
  closesAt,
  status,
  periodStart,
};
