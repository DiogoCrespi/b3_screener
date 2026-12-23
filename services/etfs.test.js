const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { getETFs } = require('./etfs');

describe('ETFs Service', () => {
    let originalGet;

    beforeEach(() => {
        originalGet = axios.get;
    });

    afterEach(() => {
        axios.get = originalGet;
    });

    test('getETFs should fetch and parse ETFs correctly while preserving order', async () => {
        axios.get = async (url) => {
            if (url === 'https://investidor10.com.br/etfs/') {
                return {
                    data: `
                        <div id="rankings">
                            <a href="/etfs/ivvb11/">IVVB11</a>
                            <a href="/etfs/bova11/">BOVA11</a>
                            <a href="/etfs/smal11/">SMAL11</a>
                        </div>
                    `
                };
            }
            if (url.includes('investidor10.com.br/etfs/')) {
                const ticker = url.split('/').filter(Boolean).pop().toUpperCase();
                // Simulate some delay for the first item to ensure parallel processing order doesn't mess up results
                if (ticker === 'IVVB11') await new Promise(r => setTimeout(r, 100));

                let price = '100,00';
                if (ticker === 'IVVB11') price = '250,50';
                else if (ticker === 'BOVA11') price = '110,20';

                return {
                    data: `<div class="cotacao">R$ ${price}</div>`
                };
            }
            if (url.includes('query1.finance.yahoo.com')) {
                return {
                    data: {
                        chart: {
                            result: [{
                                meta: {
                                    regularMarketVolume: 1000000,
                                    fiftyTwoWeekHigh: 300,
                                    fiftyTwoWeekLow: 200,
                                    regularMarketPrice: 250
                                }
                            }]
                        }
                    }
                };
            }
            return { data: '' };
        };

        const etfs = await getETFs();

        assert.strictEqual(etfs.length, 3);

        // Check order
        assert.strictEqual(etfs[0].ticker, 'IVVB11');
        assert.strictEqual(etfs[1].ticker, 'BOVA11');
        assert.strictEqual(etfs[2].ticker, 'SMAL11');

        // Check data
        assert.strictEqual(etfs[0].price, 250.5);
        assert.strictEqual(etfs[1].price, 110.2);
        assert.strictEqual(etfs[2].price, 100.0);
        assert.strictEqual(etfs[0].liquidity, 250_000_000);
        assert.strictEqual(etfs[0].variation_12m, null);
    });

    test('reads named listing columns and keeps negative returns and stated zero yield', async () => {
        axios.get = async url => {
            if (url === 'https://investidor10.com.br/etfs/') {
                return { data: `
                    <table id="rankigns"><thead><tr>
                      <th>Ativos</th><th>Preço atual</th><th>Dividend Yield</th><th>Capitalização</th><th>Variação 12m</th>
                    </tr></thead><tbody><tr>
                      <td><a href="/etfs/spyi11/">SPYI11</a></td><td>R$ 110,10</td><td>12,75%</td><td>306,86 M</td><td>-7,60%</td>
                    </tr><tr>
                      <td><a href="/etfs/ivvb11/">IVVB11</a></td><td>R$ 468,55</td><td>-</td><td>8,24 B</td><td>-</td>
                    </tr></tbody></table>
                ` };
            }
            if (url === 'https://investidor10.com.br/etfs/ivvb11/') {
                return { data: '<div class="_card"><div class="_card-header">DY</div><div class="_card-body"><span>0,00%</span></div></div>' };
            }
            if (url.includes('/IVVB11.SA')) {
                const now = Math.floor(Date.now() / 1000);
                return { data: { chart: { result: [{
                    meta: { regularMarketPrice: 468.55, regularMarketVolume: 310, currentTradingPeriod: { regular: { start: now - 60, end: now + 60 } } },
                    timestamp: [now - 86400, now - 60],
                    indicators: { quote: [{ close: [460, 468.55], volume: [500, 310], high: [465, 470], low: [454, 463] }] }
                }] } } };
            }
            throw new Error('provider unavailable');
        };

        const [spyi, ivvb] = await getETFs();
        assert.strictEqual(spyi.price, 110.10);
        assert.strictEqual(spyi.dy, 12.75);
        assert.strictEqual(spyi.market_cap, 306_860_000);
        assert.strictEqual(spyi.variation_12m, -7.60);
        assert.strictEqual(ivvb.dy, 0);
        assert.strictEqual(ivvb.variation_12m, null);
        assert.strictEqual(ivvb.liquidity, 230_000);
        assert.strictEqual(ivvb.high_52w, 470);
        assert.strictEqual(ivvb.low_52w, 454);
    });

    test('getETFs should handle missing data gracefully', async () => {
        axios.get = async (url) => {
            if (url === 'https://investidor10.com.br/etfs/') {
                return {
                    data: `
                        <div id="rankings">
                            <a href="/etfs/fail11/">FAIL11</a>
                        </div>
                    `
                };
            }
            if (url.includes('investidor10.com.br/etfs/')) {
                return { data: 'No price here' };
            }
            if (url.includes('query1.finance.yahoo.com')) {
                return { data: { chart: { result: [] } } };
            }
            return { data: '' };
        };

        const etfs = await getETFs();
        // Since price is 0 and it's filtered out, length should be 0
        assert.strictEqual(etfs.length, 0);
    });
});
