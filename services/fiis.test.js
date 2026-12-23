const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { processFund, enrichFund, getBestFIIs } = require('./fiis');

describe('FII processing pipeline', () => {
    test('keeps provenance while prioritizing valid external metadata', () => {
        const fund = { ticker: 'TEST11', price: 90, dy: 9, p_vp: 0.9, liquidity: 1000000, market_cap: 1000000000 };
        const enriched = enrichFund(fund, { price: 95, dy: 10, p_vp: 0 });
        assert.strictEqual(enriched.price, 95);
        assert.strictEqual(enriched.dy, 10);
        assert.strictEqual(enriched.p_vp, 0.9);
    });

    test('publishes classification and decision as separate dimensions', () => {
        const result = processFund({
            ticker: 'PSEC11', segment: 'Outros', price: 56, dy: 13.7,
            p_vp: 0.76, liquidity: 3200000, market_cap: 1300000000,
            num_properties: 0, vacancy: 0
        }, { ticker: 'PSEC11', segment: 'Títulos e Valores Mobiliários' }, 14.25);

        assert.strictEqual(result.exposure, 'REAL_ESTATE_CREDIT');
        assert.strictEqual(result.type, 'PAPEL');
        assert.strictEqual(result.signal, 'OPPORTUNITY');
        assert.strictEqual(result.magicNumber, null);
        assert.strictEqual(result.magicCost, null);
        assert.ok(result.pillars);
        assert.deepStrictEqual(result.data_sources, ['fundamentus', 'investidor10']);
    });

    test('passes evidence and CDI into the fund decision without replacing provider DY', async () => {
        const result = await getBestFIIs({ PSEC11: { price: 110 } }, [{
            ticker: 'PSEC11', segment: 'Títulos e Valores Mobiliários', price: 100, dy: 16,
            p_vp: 0.96, liquidity: 5000000, market_cap: 2500000000
        }], 13.75, {
            incomeEvidence: (ticker, price) => {
                assert.strictEqual(ticker, 'PSEC11');
                assert.strictEqual(price, 110);
                return { reference_yield: 14, as_of: '2026-12-22' };
            },
            cdi: 13.65
        });
        assert.strictEqual(result[0].dy, 16);
        assert.strictEqual(result[0].income_yield_used, 14);
        assert.strictEqual(result[0].income_benchmark_cdi, 13.65);
        assert.strictEqual(result[0].yield_spread_cdi, 0.35);
        assert.strictEqual(result[0].magicNumber, 86);
        assert.strictEqual(result[0].magicCost, 9460);
    });
});

describe('getBestFIIs service with Brapi failover', () => {
    let originalFetch;

    before(() => {
        originalFetch = global.fetch;
    });

    after(() => {
        global.fetch = originalFetch;
    });

    test('should fetch FIIs from Fundamentus when successful', async () => {
        global.fetch = async (url) => {
            if (url.includes('fii_resultado.php')) {
                return new Response(`
                        <table id="tabelaResultado">
                            <tbody>
                                <tr>
                                    <td><a href="detalhes.php?papel=MXRF11">MXRF11</a></td>
                                    <td>Híbrido</td>
                                    <td>10,50</td>
                                    <td>12,0%</td>
                                    <td>12,0%</td>
                                    <td>1,02</td>
                                    <td>1200000000</td>
                                    <td>5000000</td>
                                    <td>0</td>
                                    <td>0</td>
                                    <td>0</td>
                                    <td>0</td>
                                    <td>0</td>
                                </tr>
                            </tbody>
                        </table>
                    `);
            }
            return { ok: false, status: 404 };
        };

        const result = await getBestFIIs({}, null, 10.75);
        assert.ok(result.length > 0);
        assert.strictEqual(result[0].ticker, 'MXRF11');
        assert.strictEqual(result[0].data_source, 'fundamentus');
        assert.strictEqual(result[0].price, 10.5);
        assert.strictEqual(result[0].p_vp, 1.02);
    });

    test('should fallback to Brapi when Fundamentus fails', async () => {
        global.fetch = async (url) => {
            if (url.includes('fii_resultado.php')) {
                throw new Error('Fundamentus block (403)');
            }
            if (url.includes('api/quote/list')) {
                return {
                    ok: true,
                    json: async () => ({
                        stocks: [
                            {
                                stock: 'HGLG11',
                                sector: 'Industrial',
                                close: 160.0,
                                volume: 2000,
                                market_cap: 3000000000,
                                type: 'fund',
                                subType: 'fii'
                            }
                        ]
                    })
                };
            }
            return { ok: false, status: 404 };
        };

        const result = await getBestFIIs({}, null, 10.75, { includeIncomplete: true });
        assert.ok(result.length > 0);
        assert.strictEqual(result[0].ticker, 'HGLG11');
        assert.strictEqual(result[0].data_source, 'brapi_fallback');
        assert.deepStrictEqual(result[0].data_sources, ['brapi_fallback']);
        assert.strictEqual(result[0].p_vp, null);
        assert.strictEqual(result[0].vacancy, null);
        assert.strictEqual(result[0].signal, 'INSUFFICIENT_DATA');
        const enriched = await getBestFIIs({ HGLG11: { p_vp: 0.88, dy: 9.22, data_source: 'investidor10' } }, result, 10.75);
        assert.strictEqual(enriched[0].p_vp, 0.88);
        assert.deepStrictEqual(enriched[0].data_sources, ['brapi_fallback', 'investidor10']);
    });

    test('should handle failures gracefully when both fail', async () => {
        global.fetch = async (url) => {
            throw new Error('Connection refused');
        };

        const result = await getBestFIIs({}, null, 10.75);
        assert.deepStrictEqual(result, []);
    });
});
