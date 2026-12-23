
// adapters/fundamentus-stock-adapter.js
const cheerio = require('cheerio');
const { parseB3Ticker } = require('../logic/analysis-utils');
const { parseBrazilianNumber } = require('../parse-br-number');

const FUNDAMENTUS_URL = 'https://www.fundamentus.com.br/resultado.php';

const fields = {
    cotacao: 1, pl: 2, p_vp: 3, psr: 4, dividend_yield: 5,
    ev_ebit: 10, mrg_ebit: 13, mrg_liq: 14, roic: 16, roe: 17,
    liq_2meses: 18, patrimonio_liquido: 19, div_br_patrim: 20, cresc_5a: 21
};

class FundamentusStockAdapter {
    async getStocks() {
        try {
            const response = await fetch(FUNDAMENTUS_URL, {
                signal: AbortSignal.timeout(15000),
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
                }
            });

            if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
            const $ = cheerio.loadBuffer(Buffer.from(await response.arrayBuffer()), {
                encoding: { transportLayerEncodingLabel: response.headers.get('content-type')?.match(/charset=([^;]+)/i)?.[1] }
            });
            const stocks = [];
            const collectedAt = new Date().toISOString();

            $('#resultado tbody tr').each((i, el) => {
                const tds = $(el).find('td');
                const ticker = $(tds[0]).text().trim().toUpperCase();
                if (tds.length < 22 || !/^[A-Z]{4}\d{1,2}$/.test(ticker)) return;
                const metrics = Object.fromEntries(Object.entries(fields).map(([field, index]) => [
                    field, parseBrazilianNumber($(tds[index]).text())
                ]));
                stocks.push({
                    ticker,
                    ...parseB3Ticker(ticker),
                    ...metrics,
                    payout: metrics.pl > 0 && metrics.dividend_yield !== null ? metrics.dividend_yield * metrics.pl : null,
                    data_source: 'fundamentus',
                    collected_at: collectedAt
                });
            });

            if (!stocks.some(stock => stock.cotacao > 0 && stock.liq_2meses > 0)) {
                throw new Error('Fundamentus did not return any valid stock rows');
            }
            return stocks;

        } catch (error) {
            console.error('Error in FundamentusAdapter:', error.message);
            throw error; // Propagate up for failover
        }
    }
}

module.exports = FundamentusStockAdapter;
