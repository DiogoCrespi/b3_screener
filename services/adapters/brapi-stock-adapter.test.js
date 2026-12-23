const { test } = require('node:test');
const assert = require('node:assert/strict');
const BrapiStockAdapter = require('./brapi-stock-adapter');
const FundamentusStockAdapter = require('./fundamentus-stock-adapter');

test('Brapi maps its actual financial modules and excludes volume outside the two-month window', () => {
    const result = new BrapiStockAdapter().transformStock({
        symbol: 'PETR4', regularMarketPrice: 35.5, priceEarnings: 5.5, marketCap: 800e9,
        defaultKeyStatistics: { priceToBook: 1.2, dividendYield: 0.155, enterpriseToEbit: 4 },
        financialData: {
            totalRevenue: 1e12, ebitdaMargins: 0.45, operatingMargins: 0.32, profitMargins: 0.25,
            returnOnEquity: 0.30, returnOnInvestedCapital: 0.16, netDebtToEquity: -0.05, netDebtToEbitda: 0
        },
        historicalDataPrice: [
            { date: 1_800_000_000, close: 36, volume: 1_000_000 },
            { date: 1_799_913_600, close: 35, volume: 2_000_000 },
            { date: 1_793_952_000, close: 30, volume: 10_000_000 }
        ]
    });
    assert.equal(result.issuer_key, 'PETR');
    assert.equal(result.p_vp, 1.2);
    assert.equal(result.psr, 0.8);
    assert.equal(result.dividend_yield, 15.5);
    assert.equal(result.ev_ebit, 4);
    assert.equal(result.mrg_ebit, 32);
    assert.equal(result.mrg_liq, 25);
    assert.equal(result.roic, 16);
    assert.equal(result.roe, 30);
    assert.equal(result.liq_2meses, 53e6);
    assert.equal(result.div_br_patrim, -0.05);
    assert.equal(result.divida_ebitda, 0);
    assert.equal(result.payout, 85.25);
    assert.deepEqual(result.unavailable_metrics, ['cresc_5a']);
});

test('Brapi preserves unknown metrics while retaining explicit zero', () => {
    const adapter = new BrapiStockAdapter();
    const result = adapter.transformStock({
        symbol: 'VALE3', regularMarketPrice: 70, priceEarnings: 9,
        defaultKeyStatistics: { enterpriseToEbitda: 3, dividendYield: 0 },
        financialData: { ebitdaMargins: 0.42, debtToEquity: 2, returnOnAssets: 0.15 }
    });

    assert.equal(result.dividend_yield, 0);
    assert.equal(result.payout, 0);
    for (const key of ['ev_ebit', 'mrg_ebit', 'roic', 'div_br_patrim', 'liq_2meses']) {
        assert.equal(result[key], null);
        assert.ok(result.unavailable_metrics.includes(key));
    }
    assert.equal(adapter.transformStock(null), null);
});

test('Brapi requests unique ticker codes and supported modules from its object list', async t => {
    const adapter = new BrapiStockAdapter();
    adapter.token = 'test-token';
    const tickers = Array.from({ length: 12 }, (_, index) => `TEST${index}`);
    const fetch = t.mock.method(global, 'fetch', async (url, options) => {
        const parsed = new URL(url);
        if (parsed.pathname.endsWith('/list')) {
            assert.equal(parsed.searchParams.get('type'), 'stock');
            return Response.json({ stocks: [
                ...tickers.map(stock => ({ stock, type: 'stock' })),
                { stock: 'TEST0', type: 'stock' },
                { stock: 'IVVB11', type: 'fund' }
            ] });
        }
        assert.equal(options.headers.Authorization, 'Bearer test-token');
        assert.equal(parsed.searchParams.get('modules'), 'defaultKeyStatistics,financialData');
        assert.equal(parsed.searchParams.get('range'), '3mo');
        const batch = parsed.pathname.split('/').at(-1).split(',');
        assert.ok(batch.length <= 10);
        return Response.json({ results: batch.map(symbol => ({ symbol, regularMarketPrice: 10 })) });
    });

    assert.deepEqual((await adapter.getStocks()).map(stock => stock.ticker), tickers);
    assert.equal(fetch.mock.callCount(), 3);
});

test('Fundamentus preserves negative equity, genuine zero and missing numbers', async t => {
    const values = ['PETR4', '41,03', '5,5', '1,2', '2,8', '0,00%', '', '', '', '', '4,50', '', '', '32,50%', '25,1%', '', '16%', '30%', '1.234.567,00', '-1.500,00', '-1,20', '-'];
    t.mock.method(global, 'fetch', async () => new Response(
        `<table id="resultado"><tbody><tr>${values.map(value => `<td>${value}</td>`).join('')}</tr></tbody></table>`
    ));

    const [stock] = await new FundamentusStockAdapter().getStocks();
    assert.equal(stock.ticker, 'PETR4');
    assert.equal(stock.liq_2meses, 1_234_567);
    assert.equal(stock.patrimonio_liquido, -1500);
    assert.equal(stock.div_br_patrim, -1.2);
    assert.equal(stock.payout, 0);
    assert.equal(stock.cresc_5a, null);
});

test('Fundamentus rejects a successful HTTP response without stock rows', async t => {
    t.mock.method(global, 'fetch', async () => new Response('<html><p>Temporarily unavailable</p></html>'));
    await assert.rejects(new FundamentusStockAdapter().getStocks(), /valid stock rows/);
});
