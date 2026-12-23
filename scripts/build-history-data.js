const fs = require('fs');
const path = require('path');
const { PRICE_BASIS, updateYahooHistory, dividendHistory, alignHistoryDates } = require('./yahoo-history');
const { parseBrazilianNumber } = require('../services/parse-br-number');

const IBOV = '^BVSP';
const B3_INDEX_DAILY_URL = 'https://sistemaswebb3-listados.b3.com.br/indexStatisticsProxy/IndexCall/GetPortfolioDay/';
const HISTORY_FILE = /^(\d{4}-\d{2}-\d{2})-(stock|fii)-results\.json$/;
const CONFIG = Object.freeze({ stock: { minItems: 100 }, fund: { minItems: 50 } });
const FIELD_DEFINITIONS = Object.freeze({
  stock: ['price', 'dy', 'score', 'pvp', 'signal', 'category', 'roe', 'roic', 'liquidity', 'graham', 'bazin', 'payout', 'growth'],
  fund: ['price', 'dy', 'score', 'pvp', 'signal', 'category', 'liquidity', 'marketCap', 'vacancy', 'ffoYield', 'capRate', 'fundType', 'exposure']
});

function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function positiveOrNull(value) {
  return Number.isFinite(value) && value > 0 ? value : null;
}

function textOrNull(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function getActualTradingDate(dateStr) {
  const date = new Date(dateStr + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() - 1);
  const day = date.getUTCDay();
  if (day === 0) { // Sunday -> Friday
    date.setUTCDate(date.getUTCDate() - 2);
  } else if (day === 6) { // Saturday -> Friday
    date.setUTCDate(date.getUTCDate() - 1);
  }
  return date.toISOString().split('T')[0];
}

function normalizePoint(item, type) {
  if (type === 'stock') {
    return [
      positiveOrNull(item.cotacao), finiteOrNull(item.dividend_yield),
      finiteOrNull(item.overall_score ?? item.score), finiteOrNull(item.p_vp),
      textOrNull(item.signal), textOrNull(item.category), finiteOrNull(item.roe),
      finiteOrNull(item.roic), finiteOrNull(item.liq_2meses), positiveOrNull(item.graham_price),
      positiveOrNull(item.bazin_price), finiteOrNull(item.payout), finiteOrNull(item.cresc_5a)
    ];
  }
  return [
    positiveOrNull(item.price), finiteOrNull(item.dy),
    finiteOrNull(item.overall_score ?? item.score), finiteOrNull(item.p_vp),
    textOrNull(item.signal), textOrNull(item.category), finiteOrNull(item.liquidity),
    finiteOrNull(item.market_cap), finiteOrNull(item.vacancy), finiteOrNull(item.ffo_yield),
    finiteOrNull(item.cap_rate), textOrNull(item.type), textOrNull(item.exposure)
  ];
}

function readSnapshots(historyDir) {
  const snapshots = [];
  const rejected = [];
  for (const file of fs.readdirSync(historyDir).sort()) {
    const match = file.match(HISTORY_FILE);
    if (!match) continue;
    const [, date, sourceType] = match;
    const type = sourceType === 'fii' ? 'fund' : 'stock';
    let payload;
    try {
      payload = JSON.parse(fs.readFileSync(path.join(historyDir, file), 'utf8'));
    } catch (error) {
      rejected.push({ file, date, type, reason: 'INVALID_JSON', detail: error.message });
      continue;
    }
    const items = Array.isArray(payload.items) ? payload.items : [];
    if (items.length < CONFIG[type].minItems) {
      rejected.push({ file, date, type, reason: 'INSUFFICIENT_ITEMS', count: items.length, minimum: CONFIG[type].minItems });
      continue;
    }
    if (payload.count !== undefined && payload.count !== items.length) {
      rejected.push({ file, date, type, reason: 'COUNT_MISMATCH', count: items.length, declared: payload.count });
      continue;
    }
    const alignedDate = getActualTradingDate(date);
    snapshots.push({ file, date: alignedDate, type, payload, items });
  }
  return { snapshots, rejected };
}

function getTrailingYield(dateStr, price, dividends) {
  if (!(Number.isFinite(price) && price > 0) || !Array.isArray(dividends)) return null;
  
  const currentDate = new Date(dateStr + 'T12:00:00Z');
  const oneYearAgo = new Date(currentDate);
  oneYearAgo.setUTCFullYear(oneYearAgo.getUTCFullYear() - 1);
  if (oneYearAgo.getUTCMonth() !== currentDate.getUTCMonth()) oneYearAgo.setUTCDate(0);
  const cutoff = oneYearAgo.toISOString().slice(0, 10);
  
  let sum = 0;
  for (const div of dividends) {
    if (div.date > cutoff && div.date <= dateStr && Number.isFinite(div.amount) && div.amount > 0) {
      sum += div.amount;
    }
  }
  
  return Math.round((sum / price) * 100 * 100) / 100;
}

function parseIfixYear(year, rows) {
  const prices = {};
  for (const row of rows) {
    if (!Number.isInteger(row.day) || row.day < 1 || row.day > 31) continue;
    for (let month = 1; month <= 12; month++) {
      const raw = row[`rateValue${month}`];
      const price = typeof raw === 'number' ? raw : parseBrazilianNumber(raw);
      if (!Number.isFinite(price) || price <= 0) continue;
      const date = new Date(Date.UTC(year, month - 1, row.day));
      if (date.getUTCMonth() === month - 1) prices[date.toISOString().slice(0, 10)] = price;
    }
  }
  return prices;
}

async function updateIfixHistory(cache, through, { fetchImpl, log }) {
  const years = cache._ifix || {};
  const finalYear = Number(through.slice(0, 4));
  let updated = false;
  for (let year = 2018; year <= finalYear; year++) {
    const finalDate = year < finalYear ? `${year}-12-31` : through;
    if (years[year]?.through >= finalDate) continue;
    try {
      const params = Buffer.from(JSON.stringify({ index: 'IFIX', language: 'pt-br', year: String(year) })).toString('base64');
      const response = await fetchImpl(B3_INDEX_DAILY_URL + encodeURIComponent(params), { signal: AbortSignal.timeout(12000) });
      if (!response.ok) throw new Error(`B3 HTTP ${response.status}`);
      const { results } = await response.json();
      const prices = parseIfixYear(year, results);
      if (!Object.keys(prices).length) throw new Error('no index observations');
      years[year] = { through: finalDate, prices };
      updated = true;
    } catch (error) {
      log(`IFIX ${year}: ${error.message}`);
    }
  }
  if (updated) cache._ifix = years;
  return updated;
}

async function loadHistoryCache(tickers, through, { cachePath, offline, fetchImpl, delayMs, log }) {
  let cache = {};
  if (fs.existsSync(cachePath)) {
    try {
      cache = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    } catch (e) {
      log(`Could not parse Yahoo cache: ${e.message}`);
    }
  }

  if (offline) return cache;
  const start = '2018-01-01';
  const latestSelic = Object.keys(cache._selic || {}).sort().at(-1);
  let updated = false;
  if (!latestSelic || latestSelic < through) {
    try {
      const dateToBcb = date => date.split('-').reverse().join('/');
      const params = new URLSearchParams({ formato: 'json', dataInicial: dateToBcb(latestSelic || start), dataFinal: dateToBcb(through) });
      const url = `https://api.bcb.gov.br/dados/serie/bcdata.sgs.432/dados?${params}`;
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(12000) });
      if (!response.ok) throw new Error(`Banco Central HTTP ${response.status}`);
      const records = await response.json();
      const observations = records.flatMap(({ data, valor }) => {
        const value = Number.parseFloat(valor);
        return typeof data === 'string' && Number.isFinite(value)
          ? [[data.split('/').reverse().join('-'), value]] : [];
      });
      if (observations.length) {
        cache._selic = { ...cache._selic, ...Object.fromEntries(observations) };
        updated = true;
      }
    } catch (error) {
      log(`Selic history unavailable: ${error.message}`);
    }
  }
  const ifixUpdated = await updateIfixHistory(cache, through, { fetchImpl, log });
  const pricesUpdated = await updateYahooHistory(cache, tickers, {
    start, through, symbol: ticker => ticker === 'BRL=X' || ticker.startsWith('^') ? ticker : `${ticker}.SA`,
    fetchImpl, delayMs, log
  });
  if (updated || ifixUpdated || pricesUpdated) fs.writeFileSync(cachePath, JSON.stringify(cache));
  return cache;
}

async function buildHistoryData(options = {}) {
  const historyDir = path.resolve(options.historyDir || 'history');
  const { snapshots, rejected } = readSnapshots(historyDir);
  if (!snapshots.length) throw new Error('No valid history snapshots were found.');

  // 1. Identify unique tickers
  const tickers = new Set();
  const tickerTypes = {};
  for (const snapshot of snapshots) {
    for (const item of snapshot.items) {
      const ticker = textOrNull(item.ticker);
      if (ticker) {
        tickers.add(ticker);
        tickerTypes[ticker] = snapshot.type;
      }
    }
  }

  const localDates = snapshots.map(snapshot => snapshot.date);
  const through = localDates.at(-1);
  const yahooCache = await loadHistoryCache(['BRL=X', IBOV, ...tickers], through, {
    cachePath: path.join(historyDir, 'cache-yahoo-prices.json'),
    offline: process.env.NODE_ENV === 'test' || options.isTest || options.offline,
    fetchImpl: options.fetchImpl || fetch,
    delayMs: options.delayMs,
    log: options.log || console.log
  });

  const alignedSnapshots = alignHistoryDates(snapshots, yahooCache[IBOV]);
  const benchmarkPrices = {
    [IBOV]: yahooCache[IBOV]?.priceBasis === PRICE_BASIS ? yahooCache[IBOV].prices : {},
    IFIX: Object.assign({}, ...Object.values(yahooCache._ifix || {}).map(year => year.prices))
  };
  const dates = new Set(alignedSnapshots.map(snapshot => snapshot.date));
  for (const prices of Object.values(benchmarkPrices)) {
    for (const date of Object.keys(prices)) if (date <= through) dates.add(date);
  }
  for (const ticker of tickers) {
    const entry = yahooCache[ticker];
    if (entry?.priceBasis !== PRICE_BASIS) continue;
    for (const date of Object.keys(entry.prices)) if (date <= through) dates.add(date);
  }
  const allDates = [...dates].sort();
  const dateIndex = new Map(allDates.map((date, index) => [date, index]));

  const seriesMaps = { stock: new Map(), fund: new Map() };
  const economyByDate = new Map();
  const acceptedByType = { stock: 0, fund: 0 };

  // Populate economy data from historical caches
  const selicData = yahooCache["_selic"] || {};
  const dollarData = yahooCache["BRL=X"]?.prices || {};
  const allEconomyDates = [...new Set([...Object.keys(selicData), ...Object.keys(dollarData)])];
  
  for (const dateStr of allEconomyDates) {
    const sVal = selicData[dateStr];
    const dVal = dollarData[dateStr];
    
    economyByDate.set(dateStr, {
      selic: sVal !== undefined ? sVal : null,
      dollar: dVal !== undefined ? dVal : null
    });
  }

  // Populate close and trailing yield before layering on the saved fundamentals.
  for (const ticker of tickers) {
    const type = tickerTypes[ticker];
    const dataEntry = yahooCache[ticker];
    if (dataEntry?.priceBasis !== PRICE_BASIS) continue;
    const { prices, dividends } = dataEntry;
    
    for (const [dateStr, price] of Object.entries(prices)) {
      const index = dateIndex.get(dateStr);
      if (index === undefined) continue;
      
      if (!seriesMaps[type].has(ticker)) {
        seriesMaps[type].set(ticker, new Map());
      }
      
      const width = FIELD_DEFINITIONS[type].length;
      const point = new Array(width).fill(null);
      
      // Calculate daily trailing dividend yield
      const dy = getTrailingYield(dateStr, price, dividends);
      
      point[0] = price; // set price
      point[1] = dy;    // set dynamic trailing yield
      
      seriesMaps[type].get(ticker).set(index, point);
    }
  }

  // Keep Yahoo's closing price on overlap so the series uses the same split adjustment.
  for (const snapshot of alignedSnapshots) {
    acceptedByType[snapshot.type]++;
    const economy = snapshot.payload.economy || {};
    const currentEconomy = economyByDate.get(snapshot.date) || { selic: null, dollar: null };
    economyByDate.set(snapshot.date, {
      selic: finiteOrNull(economy.selic) ?? currentEconomy.selic,
      dollar: finiteOrNull(economy.dollar) ?? currentEconomy.dollar
    });
    const index = dateIndex.get(snapshot.date);
    for (const item of snapshot.items) {
      const ticker = textOrNull(item.ticker);
      if (!ticker) continue;
      if (!seriesMaps[snapshot.type].has(ticker)) {
        seriesMaps[snapshot.type].set(ticker, new Map());
      }
      const point = normalizePoint(item, snapshot.type);
      const previous = seriesMaps[snapshot.type].get(ticker).get(index);
      if (previous) {
        point[0] = previous[0];
        point[1] ??= previous[1];
      }
      seriesMaps[snapshot.type].get(ticker).set(index, point);
    }
  }

  const series = { stock: {}, fund: {} };
  for (const type of ['stock', 'fund']) {
    for (const ticker of [...seriesMaps[type].keys()].sort()) {
      const entries = [...seriesMaps[type].get(ticker).entries()].sort((a, b) => a[0] - b[0]);
      const dividends = dividendHistory(yahooCache[ticker], through);
      series[type][ticker] = {
        d: entries.map(([index]) => index),
        v: entries.map(([, values]) => values),
        ...(dividends ? { dividends } : {})
      };
    }
  }

  const economy = [...economyByDate.entries()]
    .filter(([date]) => dateIndex.has(date))
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, value]) => [dateIndex.get(date), value.selic, value.dollar]);
  
  const latestTimestamp = snapshots
    .map(snapshot => snapshot.payload.date)
    .filter(value => typeof value === 'string')
    .sort().at(-1) || `${allDates.at(-1)}T00:00:00.000Z`;

  const benchmarks = Object.fromEntries(Object.entries(benchmarkPrices).flatMap(([ticker, prices]) => {
    const points = Object.entries(prices).filter(([date]) => dateIndex.has(date))
      .sort(([a], [b]) => a.localeCompare(b)).map(([date, price]) => [dateIndex.get(date), price]);
    return points.length ? [[ticker, points]] : [];
  }));

  const result = {
    meta: {
      version: 1,
      generatedAt: latestTimestamp,
      range: { from: allDates[0], to: allDates.at(-1) },
      sourceFiles: snapshots.length + rejected.length,
      accepted: acceptedByType,
      rejected,
      assets: { stock: Object.keys(series.stock).length, fund: Object.keys(series.fund).length }
    },
    fields: FIELD_DEFINITIONS,
    dates: allDates,
    economy,
    benchmarks,
    series
  };
  validateArtifact(result);
  return result;
}

function validateArtifact(data) {
  if (data.meta.version !== 1 || !data.dates.length) throw new Error('Invalid history artifact metadata.');
  for (const type of ['stock', 'fund']) {
    const width = data.fields[type].length;
    for (const [ticker, entry] of Object.entries(data.series[type])) {
      if (entry.d.length !== entry.v.length) throw new Error(`${type}:${ticker} has misaligned dates and values.`);
      let previous = -1;
      entry.d.forEach((index, position) => {
        if (!Number.isInteger(index) || index <= previous || !data.dates[index]) throw new Error(`${type}:${ticker} has invalid date indexes.`);
        if (!Array.isArray(entry.v[position]) || entry.v[position].length !== width) throw new Error(`${type}:${ticker} has an invalid point width.`);
        if (entry.v[position].some(value => typeof value === 'number' && !Number.isFinite(value))) throw new Error(`${type}:${ticker} contains a non-finite number.`);
        previous = index;
      });
    }
  }
  return true;
}

function serialize(data) {
  return `window.B3_HISTORY_DATA = ${JSON.stringify(data)};\n`;
}

async function main() {
  const outputPath = path.resolve('history-data.js');
  const data = await buildHistoryData({ offline: process.argv.includes('--offline') || process.argv.includes('--check') });
  const content = serialize(data);
  if (process.argv.includes('--check')) {
    if (!fs.existsSync(outputPath) || fs.readFileSync(outputPath, 'utf8') !== content) {
      throw new Error('history-data.js is missing or stale. Run npm run build:history.');
    }
    console.log('History data artifact is valid and up to date.');
    return;
  }
  fs.writeFileSync(outputPath, content);
  console.log(`History data generated: ${data.dates.length} dates, ${data.meta.assets.stock} stocks, ${data.meta.assets.fund} funds, ${data.meta.rejected.length} rejected snapshots.`);
}

if (require.main === module) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { buildHistoryData, validateArtifact, normalizePoint, finiteOrNull, positiveOrNull, serialize, CONFIG, FIELD_DEFINITIONS, getActualTradingDate, getTrailingYield, parseIfixYear };
