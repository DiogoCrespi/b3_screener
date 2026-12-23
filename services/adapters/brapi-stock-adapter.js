const { parseB3Ticker } = require('../logic/analysis-utils');

const BATCH_SIZE = 10;
const SAMPLE_TICKERS = ['PETR4', 'MGLU3', 'VALE3', 'ITUB4'];
const numberOrNull = value => Number.isFinite(value) ? value : null;
const percent = value => Number.isFinite(value) ? Math.round(value * 10000) / 100 : null;

function getAverageDailyTurnover(history) {
    const trades = (history ?? []).filter(row =>
        Number.isFinite(row.date) && row.close > 0 && Number.isFinite(row.volume) && row.volume >= 0
    );
    if (trades.length === 0) return null;

    const end = Math.max(...trades.map(row => row.date));
    const recent = trades.filter(row => row.date >= end - 60 * 86400);
    return recent.reduce((sum, row) => sum + row.close * row.volume, 0) / recent.length;
}

class BrapiStockAdapter {
    constructor() {
        this.baseUrl = 'https://brapi.dev/api';
        this.token = process.env.MARKET_DATA_TOKEN || process.env.BRAPI_TOKEN;
    }

    async getStocks() {
        const listResponse = await fetch(`${this.baseUrl}/quote/list?type=stock`, {
            signal: AbortSignal.timeout(15000)
        });
        if (!listResponse.ok) throw new Error(`Brapi list error: ${listResponse.status}`);

        const listData = await listResponse.json();
        const symbols = new Set((listData.stocks ?? [])
            .filter(item => item.type == null || item.type === 'stock')
            .map(item => item.stock?.trim().toUpperCase())
            .filter(symbol => /^[A-Z]{4}\d{1,2}$/.test(symbol ?? '')));
        const tickers = this.token ? [...symbols] : SAMPLE_TICKERS.filter(symbol => symbols.has(symbol));
        const headers = this.token ? { Authorization: `Bearer ${this.token}` } : {};
        const batchSize = this.token ? BATCH_SIZE : 1;
        const stocks = [];
        for (let index = 0; index < tickers.length; index += batchSize) {
            const batch = tickers.slice(index, index + batchSize);
            const url = `${this.baseUrl}/quote/${batch.join(',')}?modules=defaultKeyStatistics,financialData&range=3mo&interval=1d`;
            const response = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
            if (!response.ok) throw new Error(`Brapi quote error for ${batch.join(', ')}: ${response.status}`);

            const data = await response.json();
            const results = (data.results ?? []).map(quote => this.transformStock(quote)).filter(Boolean);
            stocks.push(...results);
        }
        if (stocks.length === 0) throw new Error('Brapi did not return any valid stock quotes');
        return stocks;
    }

    transformStock(quote) {
        if (!quote?.symbol) return null;

        const stats = quote.defaultKeyStatistics ?? {};
        const financial = quote.financialData ?? {};
        const pl = numberOrNull(quote.priceEarnings ?? stats.trailingPE);
        const dividendYield = percent(stats.dividendYield);
        const marketCap = numberOrNull(quote.marketCap);
        const liquidity = getAverageDailyTurnover(quote.historicalDataPrice);
        const metrics = {
            cotacao: numberOrNull(quote.regularMarketPrice),
            pl,
            p_vp: numberOrNull(stats.priceToBook),
            psr: marketCap > 0 && financial.totalRevenue > 0 ? marketCap / financial.totalRevenue : null,
            dividend_yield: dividendYield,
            ev_ebit: numberOrNull(stats.enterpriseToEbit),
            mrg_ebit: percent(financial.operatingMargins),
            mrg_liq: percent(financial.profitMargins ?? stats.profitMargins),
            roic: percent(financial.returnOnInvestedCapital),
            roe: percent(financial.returnOnEquity),
            liq_2meses: liquidity,
            div_br_patrim: numberOrNull(financial.netDebtToEquity),
            divida_ebitda: numberOrNull(financial.netDebtToEbitda),
            cresc_5a: null,
            payout: pl > 0 && dividendYield !== null ? dividendYield * pl : null
        };
        return {
            ...parseB3Ticker(quote.symbol),
            ticker: quote.symbol,
            ...metrics,
            data_source: 'brapi',
            collected_at: new Date().toISOString(),
            unavailable_metrics: Object.keys(metrics).filter(field => metrics[field] === null)
        };
    }
}

module.exports = BrapiStockAdapter;
