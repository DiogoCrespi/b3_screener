const { test } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { getAssetMetadata, getMultipleAssetMetadata } = require('./investidor10');

test('routes a stock unit to equities and separates market value from book value', async t => {
    const year = Number(new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }).slice(0, 4));
    const request = t.mock.method(axios, 'get', async url => {
        assert.equal(url, 'https://investidor10.com.br/acoes/bpac11/');
        return { data: `
            <div class="_card"><div class="_card-header">Cotação</div><div class="_card-body"><span>R$ 54,25</span></div></div>
            <div class="desc"><span class="name">Patrimônio Líquido</span><div class="value"><span>R$ 81,66 B</span></div></div>
            <div class="cell"><span class="title">Valor de mercado</span><span class="value"><div class="detail-value">R$ 100.500.000.000</div></span></div>
            <div class="cell"><span class="title">Dív. Líq. / Ebitda</span><span class="value">−1,22</span></div>
            <button data-indicator="Dívida Líquida / Ebitda" data-current-value="-1.23">Histórico</button>
            <div class="desc"><span class="name">Vacância</span><div class="value"><span>-</span></div></div>
            <table><thead><tr><th>Tipo</th><th>Data Com</th><th>Pagamento</th><th>Valor</th></tr></thead><tbody>
                <tr><td>Bonificação</td><td>01/01/${year - 1}</td><td>15/01/${year - 1}</td><td>7,00</td></tr>
                <tr><td>JSCP</td><td>01/01/${year - 1}</td><td>15/01/${year - 1}</td><td>0,55</td></tr>
                <tr><td>Dividendos</td><td>01/01/${year - 1}</td><td>15/01/${year + 1}</td><td>2,00</td></tr>
                <tr><td>Dividendos</td><td>31/02/${year - 1}</td><td>17/03/${year - 1}</td><td>1,00</td></tr>
                <tr><td>Dividendos</td><td>01/01/${year - 4}</td><td>15/01/${year - 4}</td><td>1,00</td></tr>
            </tbody></table>
        ` };
    });

    const metadata = await getAssetMetadata('BPAC11', 'stock');
    assert.equal(request.mock.callCount(), 1);
    assert.equal(metadata.price, 54.25);
    assert.equal(metadata.market_cap, 100_500_000_000);
    assert.equal(metadata.divida_ebitda, -1.23);
    assert.equal(metadata.vacancy, null);
    assert.equal(metadata.data_com, `01/01/${year - 1}`);
    assert.equal(metadata.last_dividend, 0.55);
    assert.equal(metadata.dividends_last_3_years, 1);
});

test('omits empty provider responses from the metadata map', async t => {
    t.mock.method(axios, 'get', async () => ({ data: '<html>Temporariamente indisponível</html>' }));
    assert.deepEqual(await getMultipleAssetMetadata(['HGLG11'], 0, 'fund'), {});
});
