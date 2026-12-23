
const cheerio = require('cheerio');
const { getSelicRate, getCdiRate } = require('./economy');

function parseTesouroBonds(html) {
    const $ = cheerio.load(html);
    const normalize = value => value.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const bonds = [];
    $('table').each((_, table) => {
        const headers = $(table).find('thead th').map((_, header) => normalize($(header).text())).get();
        const nameIndex = headers.indexOf('ativos');
        const rateIndex = headers.indexOf('rentabilidade anual');
        if (nameIndex < 0 || rateIndex < 0) return;
        const minIndex = headers.indexOf('investimento minimo');
        const priceIndex = headers.findIndex(header => header.startsWith('preco (uni'));
        const maturityIndex = headers.indexOf('vencimento');
        const estimatedIndex = headers.indexOf('rentabilidade estimada');

        $(table).find('tbody tr').each((_, row) => {
            const cells = $(row).find('td');
            const value = index => index < 0 ? null : cells.eq(index).text().trim() || null;
            const name = value(nameIndex);
            if (!name?.includes('Tesouro')) return;
            bonds.push({
                name,
                rate: value(rateIndex),
                minInvest: value(minIndex),
                price: value(priceIndex),
                maturity: value(maturityIndex),
                estimatedAnnualReturn: value(estimatedIndex)
            });
        });
    });
    return bonds;
}

async function getTesouroDirect() {
    try {
        const response = await fetch('https://investidor10.com.br/tesouro-direto/', {
            signal: AbortSignal.timeout(15000),
            headers: { 'User-Agent': 'Mozilla/5.0' }
        });
        if (!response.ok) throw new Error('HTTP error: ' + response.status);
        return parseTesouroBonds(await response.text());
    } catch (error) {
        console.error('Error fetching Tesouro Direto:', error.message);
        return [];
    }
}

async function getPrivateBenchmarks(selicParam = null, cdiParam) {
    try {
        const selic = selicParam ?? await getSelicRate();
        if (!Number.isFinite(selic) || selic < 0) return [];
        const cdi = cdiParam === undefined ? await getCdiRate() : cdiParam;
        const lci = cdi === null ? null : 100 * Math.expm1(
            252 * Math.log1p(0.90 * Math.expm1(Math.log1p(cdi / 100) / 252))
        );
        const rateLabel = value => value === null ? 'N/D' : value.toFixed(2) + '%';

        // Poupança Rule:
        // If Selic > 8.5% -> 0.5% a.m. + TR (~6.17% a.a. + TR)
        // If Selic <= 8.5% -> 70% Selic + TR
        let poupanca = 0;
        if (selic > 8.5) {
            poupanca = 6.17; // Base annual without TR
        } else {
            poupanca = selic * 0.70;
        }

        return [
            { name: 'CDB 100% CDI', rate: rateLabel(cdi), type: 'Pós-fixado' },
            { name: 'LCI/LCA 90% CDI', rate: rateLabel(lci), type: 'Isento IR' },
            { name: 'Poupança (Est.)', rate: `${poupanca.toFixed(2)}% + TR`, type: 'Isento IR' },
            { name: 'CDB Pré-fixado (Est.)', rate: `${(selic + 1.5).toFixed(2)}%`, type: 'Prefixado' } // Estimate
        ];

    } catch (error) {
        console.error('Error calculating Private Benchmarks:', error.message);
        return [];
    }
}

module.exports = { getTesouroDirect, getPrivateBenchmarks, parseTesouroBonds };
