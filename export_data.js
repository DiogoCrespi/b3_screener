const fs = require('fs');
const { getCdiRate, getDollarRate, getSelicRate } = require('./services/economy');
const { getBestStocks, demoteDuplicateIssuerRecommendations } = require('./services/stocks');
const { getBestFIIs } = require('./services/fiis');
const { getFIInfra } = require('./services/fi_infra');
const { getETFs } = require('./services/etfs');
const { getTesouroDirect, getPrivateBenchmarks } = require('./services/fixed_income');
const { getMultipleAssetMetadata } = require('./services/investidor10');
const { saveHistory } = require('./services/storage');
const { analyzeStock } = require('./services/logic/stock-rules');
const { validate } = require('./scripts/validate-data');
const { getIncomeEvidence, loadIncomeHistory } = require('./services/income-evidence');

const countBy = (items, selector) => items.reduce((counts, item) => {
    const key = selector(item);
    counts[key] = (counts[key] || 0) + 1;
    return counts;
}, {});

function byStockRank(a, b) {
    const order = { TOP_PICK: 0, OPPORTUNITY: 1, WATCHLIST: 2, REVIEW: 3, DISTRESSED: 4 };
    const isStarA = ['STAR_INCOME', 'STAR_GROWTH', 'STAR_VALUE'].includes(a.category);
    const isStarB = ['STAR_INCOME', 'STAR_GROWTH', 'STAR_VALUE'].includes(b.category);
    const aOrder = a.signal ? (order[a.signal] ?? 5) : (isStarA ? 0 : 1);
    const bOrder = b.signal ? (order[b.signal] ?? 5) : (isStarB ? 0 : 1);
    return aOrder - bOrder || (b.overall_score ?? b.score) - (a.overall_score ?? a.score);
}

async function exportData() {
    console.log('🚀 Starting Data Export for B3 Screener...');

    try {
        // 1. Initial Data Fetch
        const selic = await getSelicRate();
        if (!Number.isFinite(selic) || selic <= 0) {
            throw new Error('Central Bank API returned no valid Selic rate.');
        }

        const incomeHistory = loadIncomeHistory();
        const [dollar, stocks, rawStandardFiis, rawInfraFiis, etfs, tesouro, cdi] = await Promise.all([
            getDollarRate(),
            getBestStocks(selic, { metadataMap: {}, incomeHistory }),
            getBestFIIs({}, null, selic, { includeIncomplete: true }),
            getFIInfra(selic),
            getETFs(),
            getTesouroDirect(),
            getCdiRate()
        ]);
        const privateFixed = await getPrivateBenchmarks(selic, cdi);

        if (!Number.isFinite(dollar) || dollar <= 0) {
            throw new Error('Dollar rate API returned no valid exchange rate.');
        }

        const fundsByTicker = new Map(rawStandardFiis.map(fund => [fund.ticker, fund]));
        for (const fund of rawInfraFiis) {
            const existing = fundsByTicker.get(fund.ticker);
            fundsByTicker.set(fund.ticker, { ...fund, ...existing, segment: fund.segment });
        }
        const combinedRaw = [...fundsByTicker.values()];
        const fundTickers = [...fundsByTicker.keys()];
        const stockTickers = stocks.slice(0, 50).map(stock => stock.ticker);
        const [fundMetadata, stockMetadata] = await Promise.all([
            getMultipleAssetMetadata(fundTickers, 150, 'fund'),
            getMultipleAssetMetadata(stockTickers, 150, 'stock')
        ]);

        // 5. Second Pass: Re-process the combined list through the business logic
        console.log('⚖️  Re-processing all FIIs/Infras with verified metadata...');
        const finalFiis = await getBestFIIs(fundMetadata, combinedRaw, selic, {
            incomeEvidence: (ticker, price) => getIncomeEvidence(incomeHistory?.[ticker], price),
            cdi
        });

        // 6. Enrich stocks with metadata and re-analyze
        const enrichedStocks = stocks.map(s => {
            const meta = stockMetadata[s.ticker];
            if (!meta) return s;
            const enriched = {
                ...s,
                data_com: meta.data_com ?? s.data_com ?? null,
                data_pagamento: meta.data_pagamento ?? s.data_pagamento ?? null,
                divida_ebitda: meta.divida_ebitda ?? s.divida_ebitda ?? null,
                dividends_last_3_years: meta.dividends_last_3_years ?? s.dividends_last_3_years ?? null
            };
            return analyzeStock(enriched, selic);
        });

        const rankedStocks = enrichedStocks.sort(byStockRank);
        const finalStocks = demoteDuplicateIssuerRecommendations(rankedStocks).sort(byStockRank);

        const data = {
            updatedAt: new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }),
            economy: { dollar, selic, cdi },
            stocks: finalStocks,
            fiis: finalFiis,
            etfs,
            fixedIncome: {
                tesouro,
                private: privateFixed
            }
        };

        const validationErrors = validate(data);
        if (validationErrors.length) throw new Error(validationErrors.join(' '));

        const stockSaved = saveHistory(finalStocks, 'stock', data.economy);
        const fundsSaved = saveHistory(finalFiis, 'fii', data.economy);
        if (!stockSaved || !fundsSaved) throw new Error('Could not save the daily B3 snapshots.');
        fs.writeFileSync('data.js', `window.INVEST_DATA = ${JSON.stringify(data, null, 2)};`);

        const stats = {
            total: finalFiis.length,
            infra: finalFiis.filter(f => f.type === 'INFRA').length,
            agro: finalFiis.filter(f => f.type === 'AGRO').length,
            papel: finalFiis.filter(f => f.type === 'PAPEL').length,
            tijolo: finalFiis.filter(f => f.type === 'TIJOLO').length,
            multi: finalFiis.filter(f => f.type === 'MULTI').length,
            etfs: etfs.length,
            stockSignals: countBy(finalStocks, stock => stock.signal || 'LEGACY'),
            stockCategories: countBy(finalStocks, stock => stock.category || 'NONE'),
            fundExposures: countBy(finalFiis, fund => fund.exposure || 'UNKNOWN')
        };

        console.log('✅ Data exported successfully!');
        console.log(`📊 Statistics: ${stats.total} FIIs, ${stats.etfs} ETFs (${stats.tijolo} Tijolo, ${stats.papel} Papel, ${stats.agro} Agro, ${stats.infra} Infra, ${stats.multi} Multi)`);
        console.log('Stock signals:', stats.stockSignals);
        console.log('Stock categories:', stats.stockCategories);
        console.log('Fund exposures:', stats.fundExposures);
        return data;

    } catch (error) {
        console.error('❌ Error exporting data:', error);
        throw error;
    }
}

if (require.main === module) {
    exportData().catch(() => {
        process.exitCode = 1;
    });
}

module.exports = { exportData };
