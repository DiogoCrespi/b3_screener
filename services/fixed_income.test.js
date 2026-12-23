const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');
const { getPrivateBenchmarks, parseTesouroBonds } = require('./fixed_income');

describe('Fixed Income Service - getPrivateBenchmarks', () => {
    let originalGet;

    beforeEach(() => {
        originalGet = axios.get;
        axios.get = async () => ({ data: [{ valor: '10.00' }] });
    });

    afterEach(() => {
        axios.get = originalGet;
    });

    test('should calculate benchmarks correctly when Selic > 8.5%', async () => {
        const benchmarks = await getPrivateBenchmarks(10.5);

        assert.strictEqual(benchmarks.length, 4);

        // CDI comes from Banco Central independently of Selic.
        assert.strictEqual(benchmarks[0].name, 'CDB 100% CDI');
        assert.strictEqual(benchmarks[0].rate, '10.00%');

        // LCI/LCA compounds 90% of the daily CDI rate.
        assert.strictEqual(benchmarks[1].name, 'LCI/LCA 90% CDI');
        assert.strictEqual(benchmarks[1].rate, '8.96%');

        // Poupança for Selic > 8.5 is fixed 6.17
        assert.strictEqual(benchmarks[2].name, 'Poupança (Est.)');
        assert.strictEqual(benchmarks[2].rate, '6.17% + TR');

        // CDB Pré-fixado is Selic + 1.5
        assert.strictEqual(benchmarks[3].name, 'CDB Pré-fixado (Est.)');
        assert.strictEqual(benchmarks[3].rate, '12.00%');
    });

    test('should calculate benchmarks correctly when Selic <= 8.5% (e.g. 8.0%)', async () => {
        const benchmarks = await getPrivateBenchmarks(8.0);

        assert.strictEqual(benchmarks.length, 4);

        // CDI comes from Banco Central independently of Selic.
        assert.strictEqual(benchmarks[0].name, 'CDB 100% CDI');
        assert.strictEqual(benchmarks[0].rate, '10.00%');

        // LCI/LCA compounds 90% of the daily CDI rate.
        assert.strictEqual(benchmarks[1].name, 'LCI/LCA 90% CDI');
        assert.strictEqual(benchmarks[1].rate, '8.96%');

        // Poupança for Selic <= 8.5 is Selic * 0.70
        assert.strictEqual(benchmarks[2].name, 'Poupança (Est.)');
        assert.strictEqual(benchmarks[2].rate, '5.60% + TR');

        // CDB Pré-fixado is Selic + 1.5
        assert.strictEqual(benchmarks[3].name, 'CDB Pré-fixado (Est.)');
        assert.strictEqual(benchmarks[3].rate, '9.50%');
    });

    test('should calculate benchmarks correctly when Selic is exactly 8.5%', async () => {
        const benchmarks = await getPrivateBenchmarks(8.5);

        assert.strictEqual(benchmarks.length, 4);

        // Poupança for Selic <= 8.5 is Selic * 0.70
        assert.strictEqual(benchmarks[2].name, 'Poupança (Est.)');
        assert.strictEqual(benchmarks[2].rate, '5.95% + TR');
    });

    test('should fetch Selic rate using economy module if selicParam is null', async () => {
        // Mock axios to return 11.75
        axios.get = async () => ({
            data: [{ data: '01/01/2024', valor: '11.75' }]
        });

        const benchmarks = await getPrivateBenchmarks();

        assert.strictEqual(benchmarks.length, 4);

        assert.strictEqual(benchmarks[0].name, 'CDB 100% CDI');
        assert.strictEqual(benchmarks[0].rate, '11.75%');

        // Poupança for Selic > 8.5 is 6.17
        assert.strictEqual(benchmarks[2].name, 'Poupança (Est.)');
        assert.strictEqual(benchmarks[2].rate, '6.17% + TR');
    });

    test('shows unavailable CDI-linked rates when the provider fails', async () => {
        axios.get = async () => { throw new Error('unavailable'); };
        const benchmarks = await getPrivateBenchmarks(10.5);
        assert.strictEqual(benchmarks[0].rate, 'N/D');
        assert.strictEqual(benchmarks[1].rate, 'N/D');
        assert.strictEqual(benchmarks[2].rate, '6.17% + TR');
    });

    test('should handle errors gracefully and return an empty array', async () => {
        // If we pass an object that doesn't have a `toFixed` method, it will trigger an error in the calculation logic
        const errorBenchmarks = await getPrivateBenchmarks({});
        assert.deepStrictEqual(errorBenchmarks, []);
    });
});


test('keeps estimated yield separate from the minimum Tesouro investment', () => {
    const table = (label, value) => '<table><thead><tr><th>Ativos</th><th>Rentabilidade anual</th><th>' + label +
        '</th><th>Preço (unidade)</th><th>Vencimento</th></tr></thead><tbody><tr><td>Tesouro Prefixado 2029</td>' +
        '<td>13,49%</td><td>' + value + '</td><td>R$ 776,00</td><td>01/01/2029</td></tr></tbody></table>';
    const [current] = parseTesouroBonds(table('Rentabilidade estimada', '13,61%'));
    assert.strictEqual(current.estimatedAnnualReturn, '13,61%');
    assert.strictEqual(current.minInvest, null);
    assert.strictEqual(current.price, 'R$ 776,00');
    const [legacy] = parseTesouroBonds(table('Investimento mínimo', 'R$ 7,76'));
    assert.strictEqual(legacy.minInvest, 'R$ 7,76');
    assert.strictEqual(legacy.estimatedAnnualReturn, null);
});
