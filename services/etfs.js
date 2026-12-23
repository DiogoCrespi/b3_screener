const axios = require('axios');
const cheerio = require('cheerio');
const { normalizeText } = require('./logic/analysis-utils');
const { parseBrazilianNumber } = require('./parse-br-number');

/**
 * Fetches detailed data for a single ETF
 * @param {string} ticker
 * @returns {Promise<Object|null>}
 */
async function fetchETFDetails(ticker, listing = {}) {
    try {
        const data = {
            ticker,
            price: listing.price ?? null,
            dy: listing.dy ?? null,
            market_cap: listing.market_cap ?? null,
            variation_12m: listing.variation_12m ?? null,
            liquidity: null,
            high_52w: null,
            low_52w: null
        };

        // 1. Fetch Price from Investidor 10
        try {
            const detailUrl = `https://investidor10.com.br/etfs/${ticker.toLowerCase()}/`;
            const detailRes = await axios.get(detailUrl, {
                timeout: 10000,
                headers: { 'User-Agent': 'Mozilla/5.0' }
            });
            const $d = cheerio.load(detailRes.data);

            const cardValue = labels => {
                const card = $d('._card').filter((_, element) =>
                    labels.includes(normalizeText($d(element).find('._card-header').text()))
                ).first();
                return parseBrazilianNumber(card.find('._card-body span').first().text());
            };
            const legacyPrice = $d('.cotacao').first().text().match(/R\$\s*([\d.,]+)/)?.[1];
            data.price ??= cardValue(['valor atual', 'cotacao']) ?? parseBrazilianNumber(legacyPrice);
            data.market_cap ??= cardValue(['capitalizacao']);
            data.variation_12m ??= cardValue(['variacao 12m']);
            data.dy ??= cardValue(['dy', 'dividend yield']);
            data.liquidity = cardValue(['liquidez diaria']);
        } catch (err) {
            console.error(`⚠️ Error fetching Investidor10 for ${ticker}: ${err.message}`);
        }

        // 2. Fetch Volume/High/Low from Yahoo Finance
        try {
            const yahooUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${ticker}.SA?interval=1d&range=1y`;
            const yahooRes = await axios.get(yahooUrl, {
                timeout: 10000,
                headers: { 'User-Agent': 'Mozilla/5.0' }
            });
            const chart = yahooRes.data?.chart?.result?.[0];
            const meta = chart?.meta;
            if (meta) {
                const quotes = chart.indicators?.quote?.[0];
                const highs = (quotes?.high ?? []).filter(value => Number.isFinite(value) && value > 0);
                const lows = (quotes?.low ?? []).filter(value => Number.isFinite(value) && value > 0);
                data.high_52w = meta.fiftyTwoWeekHigh > 0 ? meta.fiftyTwoWeekHigh : highs.length ? Math.max(...highs) : null;
                data.low_52w = meta.fiftyTwoWeekLow > 0 ? meta.fiftyTwoWeekLow : lows.length ? Math.min(...lows) : null;
                const regular = meta.currentTradingPeriod?.regular;
                const sessionInProgress = regular && Date.now() / 1000 < regular.end;
                const lastTrade = (quotes?.volume ?? []).findLastIndex((volume, index) => {
                    const partialSession = sessionInProgress && chart.timestamp?.[index] >= regular.start;
                    return !partialSession && Number.isFinite(volume) && volume > 0 && quotes.close?.[index] > 0;
                });
                if (data.liquidity === null && lastTrade >= 0) {
                    data.liquidity = quotes.volume[lastTrade] * quotes.close[lastTrade];
                }
                if (meta.regularMarketPrice > 0) {
                    if (!(data.price > 0)) data.price = meta.regularMarketPrice;
                    if (data.liquidity === null && !sessionInProgress && Number.isFinite(meta.regularMarketVolume) && meta.regularMarketVolume > 0) {
                        data.liquidity = meta.regularMarketPrice * meta.regularMarketVolume;
                    }
                }
            }
        } catch { /* Listing and detail metrics remain available if Yahoo fails. */ }

        return data.price > 0 ? data : null;
    } catch (err) {
        console.error(`❌ Error processing ${ticker}:`, err.message);
        return null;
    }
}

async function getETFs() {
    console.log('📡 Discovering ETFs from Investidor10...');
    const tickers = [];
    const listings = new Map();

    try {
        const response = await axios.get('https://investidor10.com.br/etfs/', {
            timeout: 10000,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
            }
        });

        const $ = cheerio.load(response.data);

        const table = $('#rankigns,#rankings').first();
        const labels = table.find('thead th').map((_, cell) => normalizeText($(cell).text())).get();
        const collect = anchors => anchors.each((_, element) => {
            const ticker = $(element).attr('href').match(/\/etfs\/([a-z0-9]{4,6}11)\/?(?:[?#].*)?$/i)?.[1].toUpperCase();
            if (!ticker || listings.has(ticker)) return;
            const cells = $(element).closest('tr').children('td');
            const value = (...names) => {
                const index = labels.findIndex(label => names.includes(label));
                return index < 0 ? null : parseBrazilianNumber(cells.eq(index).text());
            };
            tickers.push(ticker);
            listings.set(ticker, {
                price: value('precoatual', 'preco atual', 'cotacao'),
                dy: value('dividend yield', 'dy'),
                market_cap: value('capitalizacao'),
                variation_12m: value('variacao 12m')
            });
        });
        collect(table.find('a[href*="/etfs/"]'));
        if (tickers.length === 0) collect($('a[href*="/etfs/"]'));

        console.log(`✅ Found ${tickers.length} ETF tickers.`);

        // Fetch details for each ETF
        const targetTickers = tickers.slice(0, 40); // Limit to top 40
        console.log(`📡 Fetching detailed data for ${targetTickers.length} ETFs...`);

        const CONCURRENCY_LIMIT = 5;
        const results = new Array(targetTickers.length);
        const queue = targetTickers.map((ticker, index) => ({ ticker, index }));

        const worker = async () => {
            while (queue.length > 0) {
                const item = queue.shift();
                const data = await fetchETFDetails(item.ticker, listings.get(item.ticker));
                results[item.index] = data;
            }
        };

        const workers = [];
        for (let i = 0; i < Math.min(CONCURRENCY_LIMIT, targetTickers.length); i++) {
            workers.push(worker());
        }

        await Promise.all(workers);

        // Filter out null results (ETFs that failed or were invalid) while preserving order
        return results.filter(data => data !== null);

    } catch (error) {
        console.error('❌ Error discovering ETFs:', error.message);
        return [];
    }
}

module.exports = { getETFs };
