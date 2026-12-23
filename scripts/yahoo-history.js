'use strict';

const DAY = 86400;
const PRICE_BASIS = 'split-adjusted-close';
const dateOf = timestamp => new Date(timestamp * 1000).toISOString().slice(0, 10);
const secondsOf = date => Date.parse(`${date}T00:00:00Z`) / 1000;

async function fetchHistory(symbol, from, through, { fetchImpl = fetch, withDividends = true, lookback = false } = {}) {
  const period1 = secondsOf(from) - (lookback && withDividends ? 366 * DAY : 0);
  const period2 = secondsOf(through) + DAY;
  const events = withDividends ? '&events=div,splits,capitalGains' : '';
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${period1}&period2=${period2}&interval=1d${events}`;
  const response = await fetchImpl(url, {
    headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) {
    const error = new Error(`Yahoo HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  const result = (await response.json()).chart?.result?.[0];
  if (!result?.timestamp?.length) throw new Error('no chart data');
  const closes = result.indicators?.quote?.[0]?.close || [];
  const prices = {};
  result.timestamp.forEach((timestamp, i) => {
    if (!Number.isFinite(timestamp) || !(Number.isFinite(closes[i]) && closes[i] > 0)) return;
    const date = dateOf(timestamp);
    if (date >= from && date <= through) prices[date] = Number(closes[i].toFixed(4));
  });
  if (!Object.keys(prices).length) throw new Error('no closing prices');

  const payouts = [...Object.values(result.events?.dividends || {}), ...Object.values(result.events?.capitalGains || {})];
  const dividends = withDividends ? payouts.flatMap(({ date, amount }) => (
    Number.isFinite(date) && Number.isFinite(amount) && amount > 0 ? [{ date: dateOf(date), amount }] : []
  )).sort((a, b) => a.date.localeCompare(b.date)) : [];

  return { prices, dividends, hasSplit: Object.keys(result.events?.splits || {}).length > 0 };
}

async function updateYahooHistory(cache, tickers, { start, through, symbol, fetchImpl = fetch, delayMs = 100, log = console.log } = {}) {
  let updated = false;
  let consecutiveErrors = 0;
  for (const ticker of tickers) {
    const old = cache[ticker];
    if (old?.priceBasis === PRICE_BASIS && old.through >= through) continue;
    if (old?.retryAfter > through) continue;
    const withDividends = ticker !== 'BRL=X' && !ticker.startsWith('^');
    // Re-fetch a short overlap for provider corrections, plus the full series on a split.
    const incremental = old?.priceBasis === PRICE_BASIS;
    const overlap = incremental ? dateOf(secondsOf(old.through) - 7 * DAY) : start;
    const from = overlap > start ? overlap : start;
    try {
      let full = !incremental;
      let result = await fetchHistory(symbol(ticker), from, through, { fetchImpl, withDividends, lookback: full });
      if (!full && result.hasSplit) {
        full = true;
        result = await fetchHistory(symbol(ticker), start, through, { fetchImpl, withDividends, lookback: true });
      }
      const prices = full ? result.prices : { ...old.prices, ...result.prices };
      const dividends = full ? result.dividends : [...old.dividends.filter(event => event.date < from), ...result.dividends];
      cache[ticker] = { priceBasis: PRICE_BASIS, through, prices, dividends };
      updated = true;
      consecutiveErrors = 0;
    } catch (error) {
      log(`Yahoo ${ticker}: ${error.message}`);
      if ([404, 422].includes(error.status)) {
        cache[ticker] = { ...old, retryAfter: dateOf(secondsOf(through) + 30 * DAY) };
        updated = true;
      } else if (error.status === 429 || ++consecutiveErrors >= 5) {
        break;
      }
    }
    if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
  }
  return updated;
}

function dividendHistory(entry, through) {
  if (entry?.priceBasis !== PRICE_BASIS) return undefined;
  const dates = Object.keys(entry.prices).filter(date => date <= through).sort();
  if (!dates.length) return undefined;
  const from = dates[0];
  const to = dates.at(-1);
  const byDate = new Map();
  for (const { date, amount } of entry.dividends) {
    if (date >= from && date <= to) byDate.set(date, (byDate.get(date) || 0) + amount);
  }
  return { from, to, events: [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)) };
}

function alignHistoryDates(snapshots, calendar) {
  if (calendar?.priceBasis !== PRICE_BASIS) return snapshots;
  const dates = Object.keys(calendar.prices).sort();
  if (!dates.length) return snapshots;
  let index = 0;
  return snapshots.map(snapshot => {
    if (snapshot.date < dates[0] || snapshot.date > dates.at(-1)) return snapshot;
    while (dates[index + 1] <= snapshot.date) index++;
    return { ...snapshot, date: dates[index] };
  });
}

module.exports = { PRICE_BASIS, updateYahooHistory, dividendHistory, alignHistoryDates };
