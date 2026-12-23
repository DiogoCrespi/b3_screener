const fs = require('node:fs');
const path = require('node:path');
const { PRICE_BASIS } = require('../scripts/yahoo-history');

const MAX_HISTORY_AGE_DAYS = 14;
const DAY_MS = 86400000;
const CACHE_FILE = path.join(__dirname, '..', 'history', 'cache-yahoo-prices.json');

function loadIncomeHistory(file = CACHE_FILE) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
        if (error.code !== 'ENOENT') console.warn('Income history unavailable:', error.message);
        return {};
    }
}

function yearsBefore(date, years) {
    const shifted = new Date(date + 'T00:00:00Z');
    const month = shifted.getUTCMonth();
    shifted.setUTCFullYear(shifted.getUTCFullYear() - years);
    if (shifted.getUTCMonth() !== month) shifted.setUTCDate(0);
    return shifted.toISOString().slice(0, 10);
}

function getIncomeEvidence(entry, price, cutoff = new Date().toISOString().slice(0, 10)) {
    if (!(Number.isFinite(price) && price > 0) || entry?.priceBasis !== PRICE_BASIS
        || !entry.prices || !Array.isArray(entry.dividends)) return null;

    const dates = Object.keys(entry.prices).filter(date => date <= cutoff).sort();
    const last = dates.at(-1);
    if (!last || Date.parse(cutoff) - Date.parse(last) > MAX_HISTORY_AGE_DAYS * DAY_MS) return null;
    const boundaries = [last, yearsBefore(last, 1), yearsBefore(last, 2), yearsBefore(last, 3)];
    if (dates[0] > boundaries[3]) return null;

    const payouts = [0, 0, 0];
    for (const { date, amount } of entry.dividends) {
        if (!(Number.isFinite(amount) && amount > 0)) continue;
        const period = payouts.findIndex((_, index) => date > boundaries[index + 1] && date <= boundaries[index]);
        if (period >= 0) payouts[period] += amount;
    }
    const annualYields = payouts.map(total => Number((100 * total / price).toFixed(2)));
    const [latestYield] = annualYields;
    const medianYield = [...annualYields].sort((a, b) => a - b)[1];
    return {
        yield_12m: latestYield,
        reference_yield: Math.min(latestYield, medianYield),
        annual_yields: annualYields,
        positive_years: payouts.filter(total => total > 0).length,
        as_of: last,
        source: 'yahoo_finance'
    };
}

module.exports = { getIncomeEvidence, loadIncomeHistory };
