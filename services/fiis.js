const cheerio = require('cheerio');
const { getSelicRate } = require('./economy');
const { classifyFund } = require('./logic/fund-classification');
const { analyzeFund } = require('./logic/fund-analysis');
const { parseBrazilianNumber } = require('./parse-br-number');

const FII_URL = 'https://www.fundamentus.com.br/fii_resultado.php';

async function fetchFundamentusFunds() {
    const response = await fetch(FII_URL, {
        signal: AbortSignal.timeout(15000),
        headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);

    const $ = cheerio.loadBuffer(Buffer.from(await response.arrayBuffer()), {
        encoding: { transportLayerEncodingLabel: response.headers.get('content-type')?.match(/charset=([^;]+)/i)?.[1] }
    });
    const funds = [];
    const collectedAt = new Date().toISOString();
    $('#tabelaResultado tbody tr').each((index, element) => {
        const cells = $(element).find('td');
        const ticker = $(cells[0]).text().trim().toUpperCase();
        if (cells.length < 13 || !/^[A-Z0-9]{4}11$/.test(ticker)) return;
        const number = position => parseBrazilianNumber($(cells[position]).text());
        funds.push({
            ticker,
            segment: $(cells[1]).text().trim(),
            price: number(2),
            ffo_yield: number(3),
            dy: number(4),
            p_vp: number(5),
            market_cap: number(6),
            liquidity: number(7),
            num_properties: number(8),
            cap_rate: number(11),
            vacancy: number(12),
            data_source: 'fundamentus',
            collected_at: collectedAt
        });
    });
    if (!funds.some(fund => fund.price > 0 && fund.liquidity > 0)) {
        throw new Error('Fundamentus did not return any valid FII rows');
    }
    return funds;
}

async function fetchBrapiFunds() {
    const response = await fetch('https://brapi.dev/api/quote/list?type=fund', {
        signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error(`Brapi API error: ${response.status}`);

    const data = await response.json();
    const rawFunds = data.stocks || [];

    // Filter funds that are FIIS, FIAGROS or FI-INFRAS
    const fiiFunds = rawFunds.filter(item =>
        item.type === 'fund' &&
        (item.subType === 'fii' || item.subType === 'fi-agro' || item.subType === 'fi-infra')
    );

    const collectedAt = new Date().toISOString();
    return fiiFunds.map(item => ({
        ticker: item.stock,
        segment: item.sector || 'Outros',
        price: Number.isFinite(item.close) ? item.close : null,
        ffo_yield: null,
        dy: null,
        p_vp: null,
        market_cap: Number.isFinite(item.market_cap) ? item.market_cap : null,
        liquidity: Number.isFinite(item.volume) && item.close > 0 ? item.volume * item.close : null,
        num_properties: null,
        cap_rate: null,
        vacancy: null,
        data_source: 'brapi_fallback',
        collected_at: collectedAt
    }));
}

function enrichFund(fund, metadata) {
    return {
        ...fund,
        vacancy: metadata.vacancy ?? fund.vacancy,
        dy: metadata.dy ?? fund.dy,
        p_vp: metadata.p_vp > 0 ? metadata.p_vp : fund.p_vp,
        price: metadata.price > 0 ? metadata.price : fund.price,
        liquidity: metadata.liquidity > 0 ? metadata.liquidity : fund.liquidity,
        market_cap: metadata.market_cap > 0 ? metadata.market_cap : fund.market_cap
    };
}

function processFund(fund, metadata, selic, { incomeEvidence = null, cdi = null } = {}) {
    const enriched = enrichFund(fund, metadata);
    const classification = classifyFund(enriched, metadata);
    const evidence = typeof incomeEvidence === 'function'
        ? incomeEvidence(enriched.ticker, enriched.price) : incomeEvidence;
    const decision = analyzeFund(enriched, classification, selic, { incomeEvidence: evidence, cdi });
    const strategies = [];

    if (classification.exposure === 'REAL_ESTATE_PHYSICAL' && enriched.p_vp > 0 && enriched.p_vp < 0.90) {
        strategies.push('PHYSICAL_VALUE');
    }
    if (classification.exposure.includes('CREDIT') && evidence?.reference_yield > 0
        && decision.yield_spread_cdi > 0 && enriched.p_vp >= 0.90 && decision.eligibility === 'ELIGIBLE') {
        strategies.push('CREDIT_CARRY');
    }
    strategies.push(...decision.warnings);

    const recurringYield = decision.income_evidence?.reference_yield;
    const magicNumber = Number.isFinite(recurringYield) && recurringYield > 0 ? Math.ceil(1200 / recurringYield) : null;
    const category = decision.signal === 'TOP_PICK' ? 'STAR'
        : decision.signal === 'OPPORTUNITY' ? 'OPPORTUNITY' : 'STANDARD';

    return {
        ...enriched,
        ...classification,
        ...decision,
        type: classification.type,
        score: decision.overall_score,
        category,
        strategies,
        selic,
        magicNumber,
        magicCost: magicNumber ? magicNumber * enriched.price : null,
        last_dividend: metadata.last_dividend ?? fund.last_dividend ?? null,
        external_segment: metadata.segment || null,
        data_com: metadata.data_com || null,
        data_pagamento: metadata.data_pagamento || null,
        data_sources: [...new Set([fund.data_source ?? 'fundamentus', metadata.data_source ?? (metadata.ticker ? 'investidor10' : null)].filter(Boolean))]
    };
}

async function getBestFIIs(externalMetadata = {}, baseList = null, selicParam = null,
    { includeIncomplete = false, incomeEvidence = {}, cdi = null } = {}) {
    try {
        let funds;
        if (Array.isArray(baseList)) {
            funds = baseList;
        } else {
            try {
                funds = await fetchFundamentusFunds();
            } catch (fundamentusError) {
                console.warn('⚠️ Fundamentus FIIs failed:', fundamentusError.message);
                console.log('🔄 Switching to Brapi.dev backup for FIIs...');
                try {
                    funds = await fetchBrapiFunds();
                    console.log(`✅ Successfully fetched ${funds.length} FIIs from Brapi.dev`);
                } catch (brapiError) {
                    console.error('❌ Both FII data sources failed!');
                    throw brapiError;
                }
            }
        }
        const selic = selicParam ?? await getSelicRate() ?? 12.75;

        return funds
            .map(fund => processFund(fund, externalMetadata[fund.ticker] || {}, selic, {
                incomeEvidence: typeof incomeEvidence === 'function' ? incomeEvidence : incomeEvidence?.[fund.ticker] ?? null,
                cdi
            }))
            .filter(fund => fund.liquidity > 200000)
            .filter(fund => includeIncomplete || fund.eligibility !== 'INSUFFICIENT_DATA')
            .sort((a, b) => b.overall_score - a.overall_score || b.dy - a.dy);
    } catch (error) {
        console.error('Error fetching/parsing FIIs:', error.message);
        return [];
    }
}

module.exports = { getBestFIIs, processFund, enrichFund, parseNumber: parseBrazilianNumber };
