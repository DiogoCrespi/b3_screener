const { test } = require('node:test');
const assert = require('node:assert/strict');
const { getIncomeEvidence } = require('./income-evidence');

const base = {
    priceBasis: 'split-adjusted-close',
    prices: { '2023-12-21': 90, '2026-12-21': 100, '2026-12-24': 101 },
    dividends: []
};

test('uses three separate windows and caps a recent payout spike', () => {
    const entry = {
        ...base,
        dividends: [
            { date: '2023-12-21', amount: 1 },
            { date: '2024-12-21', amount: 6 },
            { date: '2025-12-21', amount: 8 },
            { date: '2026-12-21', amount: 30 },
            { date: '2026-12-24', amount: 40 }
        ]
    };
    const result = getIncomeEvidence(entry, 100, '2026-12-23');
    assert.deepEqual(result.annual_yields, [30, 8, 6]);
    assert.equal(result.reference_yield, 8);
    assert.equal(result.positive_years, 3);
    assert.equal(result.as_of, '2026-12-21');
});

test('keeps a recent cut and distinguishes observed zero from unavailable history', () => {
    const entry = { ...base, dividends: [{ date: '2024-12-21', amount: 10 }, { date: '2025-12-21', amount: 10 }] };
    assert.equal(getIncomeEvidence(entry, 100, '2026-12-23').reference_yield, 0);
    assert.equal(getIncomeEvidence(base, 100, '2026-12-23').positive_years, 0);
    assert.equal(getIncomeEvidence(base, 100, '2027-01-10'), null);
    assert.equal(getIncomeEvidence({ ...base, priceBasis: 'legacy' }, 100, '2026-12-23'), null);
    assert.equal(getIncomeEvidence({ ...base, prices: { '2026-12-21': 100 } }, 100, '2026-12-23'), null);
});
