const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { analyzeFund } = require('./fund-analysis');

const physical = { regulatory_class: 'FII', exposure: 'REAL_ESTATE_PHYSICAL', classification_confidence: 'HIGH' };
const credit = { regulatory_class: 'FII', exposure: 'REAL_ESTATE_CREDIT', classification_confidence: 'HIGH' };

describe('fund analysis', () => {
    test('scores a liquid, large physical fund without mixing credit thresholds', () => {
        const result = analyzeFund({ price: 100, p_vp: 0.88, dy: 10, liquidity: 5000000, market_cap: 2500000000, vacancy: 3 }, physical, 14.25);
        assert.strictEqual(result.signal, 'TOP_PICK');
        assert.ok(result.pillars.valuation >= 8);
        assert.strictEqual(result.risk_level, 'LOW');
    });

    test('sends deeply discounted credit funds to review', () => {
        const result = analyzeFund({ price: 70, p_vp: 0.68, dy: 18, liquidity: 2000000, market_cap: 800000000 }, credit, 14.25);
        assert.strictEqual(result.signal, 'REVIEW');
        assert.ok(result.warnings.includes('DEEP_CREDIT_DISCOUNT'));
    });

    test('does not reward extreme trailing yield', () => {
        const result = analyzeFund({ price: 10, p_vp: 0.9, dy: 54, liquidity: 2000000, market_cap: 1000000000 }, credit, 14.25);
        assert.strictEqual(result.signal, 'REVIEW');
        assert.ok(result.pillars.income <= 2);
    });

    test('requires market cap for a top pick', () => {
        const result = analyzeFund({ price: 100, p_vp: 0.98, dy: 13, liquidity: 5000000, market_cap: 0 }, credit, 14.25);
        assert.notStrictEqual(result.signal, 'TOP_PICK');
        assert.strictEqual(result.data_quality, 'PARTIAL');
    });

    test('missing P/VP gets zero valuation and stays insufficient even with an unusual yield', () => {
        const data = { price: 100, p_vp: null, dy: 40, liquidity: 5000000, market_cap: 2500000000 };
        const result = analyzeFund(data, credit, 14.25);
        assert.strictEqual(result.signal, 'INSUFFICIENT_DATA');
        assert.strictEqual(result.data_quality, 'INSUFFICIENT');
        assert.strictEqual(result.risk_level, 'HIGH');
        assert.strictEqual(result.pillars.valuation, 0);
    });

    test('requires an actual vacancy rate before rewarding full occupancy', () => {
        const fund = { price: 100, p_vp: 0.95, dy: 10, liquidity: 5000000, market_cap: 1000000000 };
        const occupied = analyzeFund({ ...fund, vacancy: 0 }, physical, 14.25);
        for (const vacancy of [undefined, null, 'n/a', -1, 101]) {
            const unknown = analyzeFund({ ...fund, vacancy }, physical, 14.25);
            assert.strictEqual(unknown.pillars.safety, occupied.pillars.safety - 1);
            assert.strictEqual(unknown.data_quality, 'PARTIAL');
        }
    });

    test('requires verified income at or above CDI before selecting a credit fund', () => {
        const fund = { price: 100, p_vp: 0.96, dy: 15.5, liquidity: 5000000, market_cap: 2500000000 };
        const observedOnly = analyzeFund(fund, credit, 13.75, { cdi: 13.65 });
        const below = analyzeFund(fund, credit, 13.75, {
            cdi: 13.65, incomeEvidence: { reference_yield: 12 }
        });
        const above = analyzeFund(fund, credit, 13.75, {
            cdi: 13.65, incomeEvidence: { reference_yield: 14 }
        });
        assert.notStrictEqual(observedOnly.signal, 'TOP_PICK');
        assert.strictEqual(observedOnly.income_yield_used, 15.5);
        assert.strictEqual(observedOnly.yield_spread_cdi, null);
        assert.strictEqual(observedOnly.income_thesis, 'UNAVAILABLE');
        assert.ok(observedOnly.warnings.includes('MISSING_INCOME_EVIDENCE'));
        assert.notStrictEqual(below.signal, 'TOP_PICK');
        assert.strictEqual(below.yield_spread_cdi, -1.65);
        assert.strictEqual(below.income_thesis, 'BELOW_CDI');
        assert.strictEqual(above.signal, 'TOP_PICK');
        assert.strictEqual(above.risk_level, 'MEDIUM');
        assert.ok(above.warnings.includes('CREDIT_RISK_NOT_MEASURED'));
        assert.strictEqual(above.yield_spread_cdi, 0.35);
        assert.strictEqual(above.income_thesis, 'ABOVE_CDI');
    });

    test('reports a physical fund yield below CDI without discarding its valuation case', () => {
        const fund = { price: 100, p_vp: 0.88, dy: 12, liquidity: 5000000, market_cap: 2500000000, vacancy: 3 };
        const result = analyzeFund(fund, physical, 13.75, { cdi: 13.65, incomeEvidence: { reference_yield: 12 } });
        assert.strictEqual(result.signal, 'TOP_PICK');
        assert.strictEqual(result.yield_spread_cdi, -1.65);
        assert.ok(result.warnings.includes('YIELD_BELOW_CDI'));
        const unknown = analyzeFund(fund, physical, 13.75);
        assert.strictEqual(unknown.income_thesis, 'UNAVAILABLE');
        assert.strictEqual(unknown.yield_spread_cdi, null);
    });

    test('flags a substantial gap from positive FFO without treating a legacy zero as an observation', () => {
        const fund = { price: 100, p_vp: 0.88, dy: 14.5, liquidity: 5000000, market_cap: 2500000000, vacancy: 3 };
        const gap = analyzeFund({ ...fund, ffo_yield: 7 }, physical, 13.75, { cdi: 13.65 });
        const missing = analyzeFund({ ...fund, ffo_yield: 0 }, physical, 13.75, { cdi: 13.65 });
        assert.notStrictEqual(gap.signal, 'TOP_PICK');
        assert.ok(gap.warnings.includes('DISTRIBUTION_ABOVE_FFO'));
        assert.ok(!missing.warnings.includes('DISTRIBUTION_ABOVE_FFO'));
    });
});
