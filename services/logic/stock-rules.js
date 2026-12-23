
// logic/stock-rules.js
const { clamp, finiteNumber, parseB3Ticker } = require('./analysis-utils');

// Industrial margins and debt-to-EBITDA do not measure these banks and insurers.
const FINANCIAL_ISSUERS = new Set([
    'ABCB', 'BAZA', 'BBAS', 'BBDC', 'BBSE', 'BEES', 'BMEB', 'BMGB', 'BMIN', 'BNBR',
    'BPAC', 'BRSR', 'CXSE', 'IRBR', 'ITUB', 'PSSA', 'SANB'
]);
const MAX_INCOME_REFERENCE_YIELD = 16;

function isUsableDebt(debt, pvp, isNetDebt) {
    return Number.isFinite(debt) && (debt >= 0 || (isNetDebt && pvp > 0));
}

function assessB3Income(stock, { isFinancial, validDebt, debt, divEbitda, highNetDebt }) {
    const evidence = stock.income_evidence;
    const referenceYield = finiteNumber(evidence?.reference_yield, null);
    const positiveYears = evidence?.positive_years;
    const payout = finiteNumber(stock.payout, null);

    if (referenceYield === null || referenceYield < 0
        || !Number.isInteger(positiveYears) || positiveYears < 0 || positiveYears > 3) {
        return { referenceYield: null, status: 'UNCONFIRMED' };
    }

    let status = 'CONFIRMED';
    if (referenceYield === 0 || positiveYears < 2) status = 'NOT_RECURRENT';
    else if (finiteNumber(stock.pl) <= 0 || payout > 90) status = 'PAYOUT_RISK';
    else if (payout === null || payout <= 0) status = 'PAYOUT_UNAVAILABLE';
    else if (!isFinancial && (highNetDebt || (validDebt && debt > 1.5))) status = 'LEVERAGE_RISK';
    else if (!isFinancial && !validDebt && divEbitda === null) status = 'LEVERAGE_UNAVAILABLE';
    else if (referenceYield > MAX_INCOME_REFERENCE_YIELD) status = 'YIELD_RISK';
    return { referenceYield, status };
}

function buildStockDecision(s, yieldThreshold, {
    isNetDebt = true, isFinancial = false, incomeReference, highNetDebt = false,
    elevatedIncomeRisk = false, incomeInputsIncomplete = false
} = {}) {
    const price = finiteNumber(s.cotacao);
    const pl = finiteNumber(s.pl);
    const pvp = finiteNumber(s.p_vp);
    const roe = finiteNumber(s.roe);
    const roic = finiteNumber(s.roic);
    const margin = finiteNumber(s.mrg_liq);
    const growth = finiteNumber(s.cresc_5a, NaN);
    const debt = finiteNumber(s.div_br_patrim, NaN);
    const dy = finiteNumber(s.dividend_yield, NaN);
    const payout = finiteNumber(s.payout, NaN);
    const liquidity = finiteNumber(s.liq_2meses);
    const evEbit = finiteNumber(s.ev_ebit);
    const psr = finiteNumber(s.psr);
    const validDebt = !isFinancial && isUsableDebt(debt, pvp, isNetDebt);
    const warnings = [];
    const blockers = [];

    if (price <= 0) blockers.push('INVALID_PRICE');
    if (pl <= 0) blockers.push('NON_POSITIVE_EARNINGS');
    if (pvp <= 0) blockers.push('NON_POSITIVE_EQUITY');
    if (roe <= 0) blockers.push('NON_POSITIVE_ROE');
    if (!isFinancial && margin <= 0) blockers.push('NON_POSITIVE_MARGIN');
    if (dy > 25) warnings.push('EXTREME_TRAILING_YIELD');
    if (payout > 100) warnings.push('UNSUSTAINABLE_OR_NON_RECURRING_PAYOUT');
    if (!isFinancial && debt < 0 && !validDebt) warnings.push('NEGATIVE_OR_UNRELIABLE_DEBT_RATIO');
    if (highNetDebt) warnings.push('HIGH_NET_DEBT_EBITDA');
    if (growth < 0) warnings.push('NEGATIVE_FIVE_YEAR_GROWTH');
    if (liquidity <= 0) warnings.push('MISSING_LIQUIDITY');

    const missingMultiples = [price, pl, pvp, liquidity].filter(value => value === 0).length;
    const profitabilityInputs = isFinancial ? [s.roe] : [s.roe, s.mrg_liq];
    const missingProfitability = profitabilityInputs.filter(value => !Number.isFinite(finiteNumber(value, NaN))).length;
    const missingCount = missingMultiples + missingProfitability;
    const scoringInputs = isFinancial ? [dy] : [dy, debt, growth];
    const incompleteScoringInputs = isFinancial || incomeInputsIncomplete
        || !scoringInputs.every(Number.isFinite) || (dy > 0 && !(payout > 0));
    const dataQuality = missingCount >= 3 ? 'INSUFFICIENT' : missingCount || incompleteScoringInputs ? 'PARTIAL' : 'COMPLETE';

    let eligibility = 'ELIGIBLE';
    if (dataQuality === 'INSUFFICIENT') eligibility = 'INSUFFICIENT_DATA';
    else if (blockers.length > 0) eligibility = 'DISTRESSED';
    else if (warnings.includes('EXTREME_TRAILING_YIELD') || warnings.includes('UNSUSTAINABLE_OR_NON_RECURRING_PAYOUT')) eligibility = 'REVIEW';

    let quality = 0;
    if (roe >= 20) quality += 3; else if (roe >= 12) quality += 2; else if (roe > 0) quality += 1;
    if (isFinancial) {
        quality *= 2.5;
    } else {
        if (roic >= 15) quality += 2; else if (roic >= 8) quality += 1;
        if (margin >= 15) quality += 2; else if (margin >= 8) quality += 1;
        if (growth >= 10) quality += 2; else if (growth >= 3) quality += 1;
        if (validDebt && debt <= 1.5 && !highNetDebt) quality += 1;
    }

    let valuation = 0;
    if (pl > 0) {
        if (pl <= 8) valuation += 3; else if (pl <= 12) valuation += 2; else if (pl <= 18) valuation += 1;
    }
    if (pvp > 0) {
        if (pvp <= 1) valuation += 3; else if (pvp <= 1.8) valuation += 2; else if (pvp <= 3) valuation += 1;
    }
    if (isFinancial) {
        valuation *= 10 / 6;
    } else {
        if (evEbit > 0) {
            if (evEbit <= 8) valuation += 2; else if (evEbit <= 12) valuation += 1;
        }
        if (psr > 0) {
            if (psr <= 1.5) valuation += 2; else if (psr <= 3) valuation += 1;
        }
    }

    const eligibleIncomeYield = incomeReference === undefined ? dy : incomeReference;
    let income = 0;
    if (eligibleIncomeYield >= yieldThreshold && eligibleIncomeYield <= 16) income += 4;
    else if (eligibleIncomeYield >= 4 && eligibleIncomeYield <= 20) income += 2;
    if (incomeReference === undefined || eligibleIncomeYield > 0) {
        if (payout >= 25 && payout <= 80) income += 3; else if (payout > 0 && payout <= 100) income += 1;
        if (!isFinancial && growth > 0) income += 1;
        if (isFinancial ? roe >= 12 : margin > 10) income += 1;
    }
    if (dy > 25 || payout > 100) income -= 4;

    let safety = 0;
    if (liquidity >= 1000000) safety += 3; else if (liquidity >= 200000) safety += 2;
    if (validDebt && !highNetDebt && debt <= 1) safety += 3;
    else if (validDebt && !highNetDebt && debt > 1 && debt <= 2) safety += 1;
    if (payout >= 0 && payout <= 80 && (payout > 0 || dy === 0)) safety += 2;
    if (!isFinancial && growth >= 0) safety += 1;
    if (pvp > 0 && roe > 0) safety += 1;
    safety -= warnings.length;
    if (isFinancial) warnings.push('FINANCIAL_CAPITAL_NOT_ASSESSED');

    const pillars = {
        quality: clamp(quality),
        valuation: clamp(valuation),
        income: clamp(income),
        safety: clamp(safety)
    };
    const overall = clamp(
        pillars.quality * 0.35 + pillars.valuation * 0.30 +
        pillars.income * 0.20 + pillars.safety * 0.15
    );

    let signal = 'WATCHLIST';
    if (eligibility === 'INSUFFICIENT_DATA') signal = 'INSUFFICIENT_DATA';
    else if (eligibility === 'DISTRESSED') signal = 'DISTRESSED';
    else if (eligibility === 'REVIEW') signal = 'REVIEW';
    else if (overall >= 7 && pillars.quality >= 6 && pillars.safety >= 6) signal = 'TOP_PICK';
    else if (overall >= 5.5 && pillars.valuation >= 6 && pillars.safety >= 4) signal = 'OPPORTUNITY';

    return {
        eligibility,
        signal,
        risk_level: signal === 'DISTRESSED' ? 'CRITICAL'
            : eligibility !== 'ELIGIBLE' ? 'HIGH'
                : pillars.safety >= 7 && !isFinancial && !elevatedIncomeRisk ? 'LOW'
                    : pillars.safety >= 5 ? 'MEDIUM' : 'HIGH',
        data_quality: dataQuality,
        pillars,
        overall_score: Number(overall.toFixed(2)),
        blockers,
        warnings,
        payout_is_estimated: true
    };
}

// Market profiles. The rule thresholds below were calibrated for B3; other markets
// trade at structurally different multiples, so their ratios are divided by these
// scales before the rules run (e.g. a US P/L of 20 is judged like a B3 P/L of 10).
// Graham and Bazin prices always use the raw values. US scales are the ratio of
// US/B3 medians measured on 2026-10-08 (P/L 20.1 vs 11.2, P/VP 2.46 vs 1.37,
// EV/EBIT 18.1 vs 8.9, PSR 2.52 vs 0.90, DY 2.15% vs 5.51%).
const MARKET_PROFILES = Object.freeze({
    B3: Object.freeze({ id: 'B3', pl: 1, p_vp: 1, ev_ebit: 1, psr: 1, dividend_yield: 1, payoutReported: false }),
    US: Object.freeze({ id: 'US', pl: 1.8, p_vp: 1.8, ev_ebit: 2, psr: 2.5, dividend_yield: 0.4, payoutReported: true })
});

function normalizeForProfile(raw, profile) {
    if (profile.id === 'B3') return raw;
    const scaled = { ...raw };
    for (const key of ['pl', 'p_vp', 'ev_ebit', 'psr', 'dividend_yield']) {
        const value = finiteNumber(raw[key], null);
        if (value !== null) scaled[key] = value / profile[key];
    }
    return scaled;
}

/**
 * Analyzes a single stock and attaches strategies, scores, and categories.
 * @param {Object} raw - Raw stock data (ticker, pl, p_vp, etc.)
 * @param {number} selic - Current base rate (Selic for B3, Fed Funds for US)
 * @param {Object} [options] - { market: 'B3' | 'US' }
 * @returns {Object} Enriched stock object
 */
function analyzeStock(raw, selic, options = {}) {
    const profile = MARKET_PROFILES[options.market] || MARKET_PROFILES.B3;
    const s = normalizeForProfile(raw, profile);

    // Robustness: Default selic if missing
    const safeSelic = finiteNumber(selic, 11.75);
    const YIELD_THRESHOLD = Math.max(6, safeSelic * 0.5);

    // Robustness: Ensure numeric values for calculations
    const cotacao = finiteNumber(s.cotacao);
    const pl = finiteNumber(s.pl);
    const p_vp = finiteNumber(s.p_vp);
    const dividend_yield = finiteNumber(s.dividend_yield);
    const rawPl = finiteNumber(raw.pl);
    const rawPvp = finiteNumber(raw.p_vp);
    const rawDy = finiteNumber(raw.dividend_yield);
    const debt = finiteNumber(s.div_br_patrim, NaN);
    const growth = finiteNumber(s.cresc_5a, NaN);
    const isB3 = profile.id === 'B3';
    const isFinancial = isB3 && FINANCIAL_ISSUERS.has(s.issuer_key || parseB3Ticker(s.ticker).issuer_key);
    const validDebt = !isFinancial && isUsableDebt(debt, p_vp, isB3);
    const divEbitda = finiteNumber(s.divida_ebitda, null);
    const highNetDebt = isB3 && !isFinancial && divEbitda > 3.5;
    const income = isB3 ? assessB3Income(s, { isFinancial, validDebt, debt, divEbitda, highNetDebt }) : null;
    const confirmedIncome = income?.status === 'CONFIRMED';
    const scoringYield = isB3 ? (confirmedIncome ? income.referenceYield : 0) : dividend_yield;

    // Graham Fair Value
    let graham_fair_price = 0;
    if (cotacao > 0 && rawPl > 0 && rawPvp > 0) {
        graham_fair_price = finiteNumber(cotacao * Math.sqrt(22.5 / (rawPl * rawPvp)));
    }
    const upside = graham_fair_price > 0 ? finiteNumber((graham_fair_price / cotacao - 1) * 100) : 0;

    // Bazin Price (Ceiling Price @ YIELD_THRESHOLD, expressed in the market's own yield scale)
    const marketYieldThreshold = YIELD_THRESHOLD * profile.dividend_yield;
    const bazinYield = isB3 ? scoringYield : rawDy;
    const unavailableBazin = isB3 ? null : 0;
    const bazin_price = cotacao > 0 && bazinYield > 0 ? finiteNumber(cotacao * (bazinYield / marketYieldThreshold)) : unavailableBazin;
    const bazin_upside = bazin_price > 0 ? finiteNumber((bazin_price / cotacao - 1) * 100) : unavailableBazin;

    // --- STRATEGY CLASSIFICATION ---
    const strategies = [];

    // 💎 Quality (Compounders): High ROE, Safe, Profitable, Good Margins, Growing
    // IMPROVED: Flexible ROIC logic to capture more quality companies
    // Option 1: ROE > 15 AND ROIC > 10 (capital-intensive companies like utilities)
    // Option 2: ROE > 12 AND ROIC > 15 (high efficiency companies)
    if (s.mrg_liq > 10 && validDebt && debt < 1 && growth > 5 && !highNetDebt) {
        if ((s.roe > 15 && s.roic > 10) || (s.roe > 12 && s.roic > 15)) {
            strategies.push('QUALITY');
        }
    }

    // 💰 Dividends: High Yield, Low Risk, Sustainable
    // CRITICAL FIX: Perenne detection uses HIGH MARGIN, not low debt
    // Utilities (TAEE11, EGIE3) have high debt but predictable margins (15%+)
    // Insurers (BBSE3) have low debt but also high margins
    const isLikelyPerenne = s.mrg_liq > 15 && s.roe > 12; // High margin + stable ROE = Utility/Insurance
    const maxPayout = isLikelyPerenne ? 100 : 90;

    const incomeProfitability = isFinancial ? s.roe >= 12 : s.mrg_liq > 10 && growth > 0;
    if (scoringYield > YIELD_THRESHOLD && incomeProfitability && s.payout > 0 && s.payout <= maxPayout) {
        strategies.push('DIVIDEND');
    }

    // 📉 Discount/Value: Cheap P/L and P/VP
    if (s.pl > 0 && s.pl < 10 && s.p_vp > 0 && s.p_vp < 1.0) {
        strategies.push('VALUE');
    }

    // 🚀 Growth: High Revenue CAGR
    if (s.cresc_5a > 15 && s.roe > 10) {
        strategies.push('GROWTH');
    }

    // 🪄 Magic Formula (Greenblatt-ish)
    if (s.roic > 15 && s.ev_ebit > 0 && s.ev_ebit < 10) {
        strategies.push('MAGIC');
    }

    // 🐢 Bazin Safe (Legacy + New)
    const passesBazinScreen = isB3
        ? confirmedIncome && scoringYield > YIELD_THRESHOLD && s.liq_2meses > 100000 && (isFinancial || growth > -5)
        : s.dividend_yield > 6 && validDebt && debt < 1 && s.liq_2meses > 100000 && growth > -5;
    if (passesBazinScreen) {
        strategies.push('BAZIN');
    }

    // --- SCORING SYSTEM (0-10) ---
    let score = 0;

    // Valuation
    if (s.pl < 10 && s.pl > 0) score++;
    if (s.p_vp < 1.0 && s.p_vp > 0) score++;
    if (!isFinancial && s.ev_ebit < 8 && s.ev_ebit > 0) score++;

    // Valuation (PSR)
    if (!isFinancial && s.psr < 2.0 && s.psr > 0) score++;

    // Efficiency & Profitability (Graduated ROE scoring)
    if (s.roe > 15) score += 2; // Excellent ROE
    else if (s.roe > 10) score += 1; // Good ROE (mature sectors)
    if (!isFinancial && s.roic > 15) score++;
    if (!isFinancial && s.mrg_liq > 10) score++;

    // Revenue-growth proxy. Use the market-adjusted multiple only for scoring.
    const peg_ratio = rawPl > 0 && growth > 0 ? finiteNumber(rawPl / growth, null) : null;
    const adjustedGrowthMultiple = pl > 0 && growth > 0 ? finiteNumber(pl / growth, Infinity) : Infinity;
    if (adjustedGrowthMultiple < 0.5) score += 2;
    else if (adjustedGrowthMultiple < 1) score++;

    // Dividends (Capped at 16%)
    const effectiveDy = Math.min(scoringYield, MAX_INCOME_REFERENCE_YIELD);
    if (dividend_yield > MAX_INCOME_REFERENCE_YIELD) {
        strategies.push('HIGH_VOLATILITY'); // Alert tag for extremely high yields
    }
    if (effectiveDy > YIELD_THRESHOLD) score++;

    // Trend / Innovation Check (Proxy: Revenue contraction 5y)
    // "Lucro Atual < Lucro 5 Anos Atrás" -> Using Revenue Growth < 0 as proxy
    if (!isFinancial && s.cresc_5a < 0) {
        score -= 3;
    }

    // Health
    if (validDebt && debt < 1 && !highNetDebt) score++;
    if (s.liq_2meses > 1000000) score++; // Liquidity Bonus

    // Upside Potential
    if (upside > 25 || bazin_upside > 20) score++;

    // Payout Ratio (Dividend Sustainability) - CRITICAL FIX: Stronger penalties
    if (s.payout > 0) {
        if ((!isB3 || confirmedIncome) && s.payout >= 30 && s.payout <= 60) score += 2; // Ideal range
        else if ((!isB3 || confirmedIncome) && s.payout > 60 && s.payout <= 80) score += 1; // Acceptable
        else if (s.payout > 150) score -= 5; // Red flag (likely capital return, not dividend)
        else if (s.payout > 100) score -= 4; // Unsustainable (paying more than earning)
        else if (s.payout > 90) score -= 2; // High risk
        else if (s.payout > 80 && !isLikelyPerenne) score -= 1; // Risky for non-perennes
    }

    // Cap score at 10
    score = Math.min(score, 10);

    // Determine Main Category for UI (Star vs Opportunity)
    let category = null;

    // CRITICAL: Disqualify from STAR if payout > 100% (likely one-time distribution)
    const isUnsustainablePayout = s.payout > 100;

    if ((score >= 7 || strategies.length >= 3) && !isUnsustainablePayout) {
        category = 'STAR';
    } else {
        // Refined Opportunity Logic
        if (s.pl > 0 && s.div_br_patrim < 2.5 && (s.roe > 5 || (s.dividend_yield > 4))) {
            if (s.p_vp < 0.95 || s.pl < 9 || s.ev_ebit < 10) {
                category = 'OPPORTUNITY';
            }
        }
    }

    // Turnaround Candidates context
    if (s.pl < 0 && s.mrg_ebit > 0 && s.cotacao > 2) {
        strategies.push('TURNAROUND');
        if (!category) category = 'OPPORTUNITY';
    }

    const decision = buildStockDecision(s, YIELD_THRESHOLD, {
        isNetDebt: isB3,
        isFinancial,
        incomeReference: isB3 ? scoringYield : undefined,
        highNetDebt,
        elevatedIncomeRisk: isB3 && (dividend_yield > MAX_INCOME_REFERENCE_YIELD
            || ['PAYOUT_RISK', 'LEVERAGE_RISK', 'YIELD_RISK'].includes(income.status)),
        incomeInputsIncomplete: isB3 && (rawDy > 0 || income.referenceYield > 0)
            && ['UNCONFIRMED', 'PAYOUT_UNAVAILABLE', 'LEVERAGE_UNAVAILABLE'].includes(income.status)
    });

    // Compute new Star categories
    const isStarIncome =
        decision.eligibility === 'ELIGIBLE' &&
        decision.overall_score >= 6.5 &&
        decision.pillars.quality >= 5 &&
        decision.pillars.safety >= 5 &&
        scoringYield >= YIELD_THRESHOLD &&
        s.payout > 0 && s.payout <= 100 &&
        (isB3 ? confirmedIncome : validDebt && debt <= 1.5);

    const isStarGrowth =
        decision.eligibility === 'ELIGIBLE' &&
        decision.overall_score >= 6.5 &&
        decision.pillars.quality >= 6 &&
        s.cresc_5a >= 8 &&
        s.roe >= 12 &&
        s.roic >= 10;

    const isStarValue =
        decision.eligibility === 'ELIGIBLE' &&
        decision.overall_score >= 6.5 &&
        decision.pillars.safety >= 5 &&
        pl > 0 && pl <= 12 &&
        p_vp > 0 && p_vp <= 1.5 &&
        upside > 0 &&
        !highNetDebt && (isFinancial || (validDebt && debt <= 1.5));

    // --- SPECIALIZED SCORE FORMULAS ---

    // 1. Income Score
    // Weight: 50% DY, 30% Bazin margin, 20% P/VP.
    let score_dy = 0;
    if (dividend_yield >= 12) score_dy = 10;
    else if (dividend_yield >= 8) score_dy = 8 + (dividend_yield - 8) * 0.5;
    else if (dividend_yield >= 6) score_dy = 6 + (dividend_yield - 6) * 1.0;
    else score_dy = Math.max(0, dividend_yield);

    let score_bazin_margin = 0;
    if (bazin_price > 0) {
        if (bazin_upside >= 50) score_bazin_margin = 10;
        else if (bazin_upside >= 0) score_bazin_margin = 7 + (bazin_upside / 50) * 3;
        else if (bazin_upside >= -20) score_bazin_margin = 5 + (bazin_upside + 20) / 20 * 2;
    }

    let score_pvp_income = 0;
    if (p_vp > 0) {
        if (p_vp <= 1.0) score_pvp_income = 10;
        else if (p_vp <= 1.5) score_pvp_income = 7 + (1.5 - p_vp) / 0.5 * 3;
        else if (p_vp <= 2.0) score_pvp_income = 4 + (2.0 - p_vp) / 0.5 * 3;
    }

    const payout = finiteNumber(s.payout);
    const coverageScore = payout <= 60 ? 10 : clamp(10 * (90 - payout) / 30);
    const score_income = isB3
        ? (confirmedIncome ? Number((
            0.50 * clamp(7 * scoringYield / YIELD_THRESHOLD) + 0.30 * coverageScore + 0.20 * decision.pillars.safety
        ).toFixed(2)) : null)
        : Math.round((0.5 * score_dy + 0.3 * score_bazin_margin + 0.2 * score_pvp_income) * 100) / 100;

    // 2. Growth Score
    // Weight: 50% revenue CAGR, 50% ROE.
    const cresc5a = finiteNumber(s.cresc_5a);
    let score_cagr = 0;
    if (cresc5a >= 20) score_cagr = 10;
    else if (cresc5a >= 10) score_cagr = 7 + (cresc5a - 10) * 0.3;
    else if (cresc5a >= 5) score_cagr = 4 + (cresc5a - 5) * 0.6;
    else score_cagr = Math.max(0, cresc5a) * 0.8;

    const roeVal = finiteNumber(s.roe);
    let score_roe_growth = 0;
    if (roeVal >= 20) score_roe_growth = 10;
    else if (roeVal >= 15) score_roe_growth = 8 + (roeVal - 15) * 0.4;
    else if (roeVal >= 10) score_roe_growth = 5 + (roeVal - 10) * 0.6;
    else score_roe_growth = Math.max(0, roeVal) * 0.5;

    const score_growth = Math.round((0.5 * score_cagr + 0.5 * score_roe_growth) * 100) / 100;

    // 3. Value Score
    // Weight: 50% P/VP, 50% Graham Upside.
    let score_pvp_value = 0;
    if (p_vp > 0) {
        if (p_vp <= 0.5) score_pvp_value = 10;
        else if (p_vp <= 1.0) score_pvp_value = 7 + (1.0 - p_vp) / 0.5 * 3;
        else if (p_vp <= 1.5) score_pvp_value = 4 + (1.5 - p_vp) / 0.5 * 3;
    }

    let score_graham_value = 0;
    if (graham_fair_price > 0) {
        if (upside >= 100) score_graham_value = 10;
        else if (upside >= 50) score_graham_value = 8 + (upside - 50) * 0.04;
        else if (upside >= 0) score_graham_value = 5 + upside * 0.06;
    }

    let base_value_score = 0.5 * score_pvp_value + 0.5 * score_graham_value;

    // Safety lock: Se Dividendos nos últimos 3 anos == 0 OU Se Dívida/Ebitda > 3.5, aplique uma penalidade de -3.0 pontos
    const div3y = s.dividends_last_3_years !== undefined ? s.dividends_last_3_years : null;
    const hasNoRecentDividends = (div3y !== null && div3y === 0);
    const hasHighDebtRatio = (divEbitda !== null && divEbitda > 3.5);

    if (hasNoRecentDividends || hasHighDebtRatio) {
        base_value_score = Math.max(0, base_value_score - 3.0);
    }

    const score_value = Math.round(base_value_score * 100) / 100;

    let signal = decision.signal;
    category = null;

    if (isStarIncome || isStarGrowth || isStarValue) {
        signal = 'TOP_PICK';
        if (isStarIncome) category = 'STAR_INCOME';
        else if (isStarGrowth) category = 'STAR_GROWTH';
        else category = 'STAR_VALUE';
    } else if (decision.signal === 'OPPORTUNITY') {
        category = 'OPPORTUNITY';
    }

    const marketFields = isB3 ? {
        income_reference_yield: income.referenceYield,
        income_status: income.status,
        ...(isFinancial ? { financial_capital_not_assessed: true } : {})
    } : {
        market: profile.id,
        payout_is_estimated: !profile.payoutReported
    };

    return {
        ...raw,
        graham_price: graham_fair_price,
        upside,
        bazin_price,
        bazin_upside,
        yield_threshold: marketYieldThreshold,
        selic,
        score,
        strategies,
        peg_ratio,
        ...decision,
        signal,
        category,
        is_star_income: isStarIncome,
        is_star_growth: isStarGrowth,
        is_star_value: isStarValue,
        score_income,
        score_growth,
        score_value,
        ...marketFields
    };
}

module.exports = { analyzeStock, buildStockDecision, MARKET_PROFILES };

