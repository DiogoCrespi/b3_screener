const { clamp, finiteNumber } = require('./analysis-utils');

function analyzeFund(fund, classification, selic, { incomeEvidence = null, cdi = null } = {}) {
    const price = finiteNumber(fund.price);
    const pvp = finiteNumber(fund.p_vp);
    const reportedYield = finiteNumber(fund.dy, NaN);
    const dy = reportedYield >= 0 ? reportedYield : null;
    const referenceYield = Number.isFinite(incomeEvidence?.reference_yield) && incomeEvidence.reference_yield >= 0
        ? incomeEvidence.reference_yield : null;
    const incomeYield = referenceYield ?? dy;
    const benchmark = Number.isFinite(cdi) && cdi >= 0 ? cdi : null;
    const spread = referenceYield !== null && benchmark !== null ? Number((referenceYield - benchmark).toFixed(2)) : null;
    const liquidity = finiteNumber(fund.liquidity);
    const marketCap = finiteNumber(fund.market_cap);
    const reportedVacancy = finiteNumber(fund.vacancy, NaN);
    const vacancy = reportedVacancy >= 0 && reportedVacancy <= 100 ? reportedVacancy : null;
    const exposure = classification.exposure;
    const isPhysical = exposure === 'REAL_ESTATE_PHYSICAL';
    const isCredit = ['REAL_ESTATE_CREDIT', 'AGRO_CREDIT', 'INFRA_CREDIT'].includes(exposure);
    const riskNotMeasured = !isPhysical && exposure !== 'UNKNOWN';
    const ffoYield = finiteNumber(fund.ffo_yield, NaN);
    const distributionAboveFfo = isPhysical && ffoYield > 0 && dy !== null
        && dy - ffoYield > Math.max(3, 0.25 * dy);
    const blockers = [];
    const warnings = [];

    if (price <= 0) blockers.push('INVALID_PRICE');
    if (pvp <= 0) blockers.push('INVALID_PVP');
    if (liquidity <= 0) blockers.push('MISSING_LIQUIDITY');
    if (exposure === 'UNKNOWN') warnings.push('UNKNOWN_EXPOSURE');
    if (marketCap <= 0) warnings.push('MISSING_MARKET_CAP');
    if (dy > 25) warnings.push('EXTREME_TRAILING_YIELD');
    if (isCredit && pvp > 0 && pvp < 0.75) {
        warnings.push('DEEP_CREDIT_DISCOUNT');
    }
    if (isPhysical && pvp > 0 && pvp < 0.60) {
        warnings.push('DEEP_PHYSICAL_DISCOUNT');
    }
    if (isPhysical && vacancy !== null && vacancy > 20) {
        warnings.push('HIGH_VACANCY');
    }

    const requiresReview = warnings.includes('EXTREME_TRAILING_YIELD') || warnings.includes('DEEP_CREDIT_DISCOUNT') || warnings.includes('DEEP_PHYSICAL_DISCOUNT');
    const eligibility = blockers.length ? 'INSUFFICIENT_DATA' : requiresReview ? 'REVIEW' : 'ELIGIBLE';

    let valuation = 0;
    if (pvp <= 0) {
        valuation = 0;
    } else if (isPhysical) {
        if (pvp >= 0.75 && pvp <= 0.95) valuation = 9;
        else if (pvp > 0.95 && pvp <= 1.05) valuation = 7;
        else if (pvp >= 0.65 && pvp < 0.75) valuation = 5;
        else if (pvp < 0.65) valuation = 2;
        else valuation = 4;
    } else if (isCredit) {
        if (pvp >= 0.90 && pvp <= 1.03) valuation = 9;
        else if (pvp >= 0.82 && pvp < 0.90) valuation = 6;
        else if (pvp < 0.82) valuation = 2;
        else valuation = 5;
    } else {
        if (pvp >= 0.80 && pvp <= 1.0) valuation = 8;
        else if (pvp < 0.80) valuation = 5;
        else valuation = 4;
    }

    // A nominal cash-rate comparison is a hurdle for credit income, not a total-return forecast.
    const policyRate = benchmark ?? finiteNumber(selic);
    const peerYieldTarget = isCredit
        ? Math.max(9, policyRate)
        : Math.max(8, policyRate - 3);
    let income = 0;
    if (incomeYield > 20 || dy > 25) income = 2;
    else if (incomeYield >= peerYieldTarget) income = 9;
    else if (incomeYield >= peerYieldTarget - 2) income = 7;
    else if (incomeYield > 0) income = 4;

    let liquidityScore = 0;
    if (liquidity >= 4000000) liquidityScore = 10;
    else if (liquidity >= 1500000) liquidityScore = 8;
    else if (liquidity >= 800000) liquidityScore = 6;
    else if (liquidity >= 400000) liquidityScore = 4;
    else if (liquidity > 0) liquidityScore = 2;

    let safety = 5;
    if (marketCap >= 2000000000) safety += 3;
    else if (marketCap >= 1000000000) safety += 2;
    else if (marketCap > 0 && marketCap < 400000000) safety -= 2;
    if (classification.classification_confidence === 'HIGH') safety += 1;
    else if (classification.classification_confidence === 'LOW') safety -= 2;
    if (isPhysical && vacancy !== null) {
        if (vacancy <= 5) safety += 1;
        else if (vacancy > 15) safety -= 3;
    }
    safety -= warnings.length;
    if (distributionAboveFfo) {
        warnings.push('DISTRIBUTION_ABOVE_FFO');
        income = Math.min(income, 5);
    }

    // Coverage warnings describe evidence gaps. They do not imply that a loss occurred.
    if (referenceYield === null) warnings.push('MISSING_INCOME_EVIDENCE');
    if (isCredit) warnings.push('CREDIT_RISK_NOT_MEASURED');
    else if (riskNotMeasured) warnings.push('PORTFOLIO_RISK_NOT_MEASURED');
    if (isPhysical && vacancy === null) warnings.push('MISSING_VACANCY');
    if (spread !== null && spread < 0) warnings.push('YIELD_BELOW_CDI');

    const pillars = {
        valuation: clamp(valuation),
        income: clamp(income),
        liquidity: clamp(liquidityScore),
        safety: clamp(safety)
    };
    const overall = clamp(
        pillars.valuation * 0.25 + pillars.income * 0.25 +
        pillars.liquidity * 0.20 + pillars.safety * 0.30
    );

    const hasPhysicalCase = isPhysical && vacancy !== null && vacancy <= 20 && !distributionAboveFfo && pillars.income >= 7;
    const hasCreditIncomeCase = isCredit && referenceYield > 0 && spread !== null && spread >= 0 && pillars.income >= 7;
    const meetsTopPick = (hasPhysicalCase || hasCreditIncomeCase) && overall >= 7.5
        && pillars.safety >= 7 && liquidity >= 1000000 && marketCap >= 1000000000;
    let signal = 'WATCHLIST';
    if (eligibility === 'INSUFFICIENT_DATA') signal = 'INSUFFICIENT_DATA';
    else if (eligibility === 'REVIEW') signal = 'REVIEW';
    else if (meetsTopPick) signal = 'TOP_PICK';
    else if (overall >= 6 && pillars.safety >= 5) signal = 'OPPORTUNITY';

    return {
        eligibility,
        signal,
        risk_level: eligibility !== 'ELIGIBLE' ? 'HIGH'
            : pillars.safety >= 7 && isPhysical && vacancy !== null && !distributionAboveFfo ? 'LOW'
                : pillars.safety >= 5 ? 'MEDIUM' : 'HIGH',
        data_quality: blockers.length ? 'INSUFFICIENT'
            : marketCap <= 0 || referenceYield === null || riskNotMeasured || (isPhysical && vacancy === null) ? 'PARTIAL' : 'COMPLETE',
        pillars,
        overall_score: Number(overall.toFixed(2)),
        blockers,
        warnings,
        yield_is_trailing: true,
        income_evidence: incomeEvidence,
        income_yield_used: incomeYield,
        income_benchmark_cdi: benchmark,
        yield_spread_cdi: spread,
        income_thesis: spread === null ? 'UNAVAILABLE'
            : spread > 0 ? 'ABOVE_CDI' : spread < 0 ? 'BELOW_CDI' : 'AT_CDI'
    };
}

module.exports = { analyzeFund };
