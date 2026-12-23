const { exportData } = require('./export_data');

const formatMetric = (value, digits, suffix = '') =>
    Number.isFinite(value) ? value.toFixed(digits) + suffix : 'N/A';
const formatLiquidity = value => Number.isFinite(value) ? value.toLocaleString('pt-BR') : 'N/A';

async function main() {
    console.log('--- B3 SCREENER DASHBOARD (New Architecture) ---\n');
    console.log('Fetching data... please wait.');

    const { economy: { dollar, selic, cdi }, stocks, fiis, etfs } = await exportData();

    console.log('================================================================================');
    console.log(` 🇧🇷 B3 DASHBOARD | USD: R$ ${formatMetric(dollar, 2)} | SELIC: ${formatMetric(selic, 2, '%')} | CDI: ${formatMetric(cdi, 2, '%')}`);
    console.log('================================================================================\n');

    // --- STOCK DISPLAY ---
    const starIncome = stocks.filter(s => s.is_star_income)
        .sort((a, b) => (b.score_income ?? 0) - (a.score_income ?? 0));
    const starGrowth = stocks.filter(s => s.is_star_growth);
    const starValue = stocks.filter(s => s.is_star_value);
    const opportunityStocks = stocks.filter(s => s.category === 'OPPORTUNITY');

    const printHeader = (title, criteria) => {
        console.log(`\n--- ${title} ---`);
        console.log(`Criteria: ${criteria}`);
        console.log('-'.repeat(110));
        console.log(
            'Ticket'.padEnd(8) +
            'Price'.padEnd(9) +
            'P/VP'.padEnd(6) +
            'DY%'.padEnd(7) +
            'DY Ref%'.padEnd(9) +
            'CAGR%'.padEnd(8) +
            'D/Eq'.padEnd(6) +
            'Graham'.padEnd(9) +
            'Bazin'.padEnd(9) +
            'Upside'.padEnd(8) +
            'EV/EBIT'.padEnd(8) +
            'Score'.padEnd(6) +
            'PSR'.padEnd(6) +
            'PEG'
        );
        console.log('-'.repeat(110));
    };

    const printStocks = (list, type, limit = 10) => {
        if (list.length > 0) {
            list.slice(0, limit).forEach(s => {
                let displayScore = s.score;
                if (type === 'income') displayScore = s.score_income ?? s.score;
                else if (type === 'growth') displayScore = s.score_growth ?? s.score;
                else if (type === 'value') displayScore = s.score_value ?? s.score;

                console.log(
                    s.ticker.padEnd(8) +
                    formatMetric(s.cotacao, 2).padEnd(9) +
                    formatMetric(s.p_vp, 2).padEnd(6) +
                    formatMetric(s.dividend_yield, 1, '%').padEnd(7) +
                    formatMetric(s.income_reference_yield, 1, '%').padEnd(9) +
                    formatMetric(s.cresc_5a, 1, '%').padEnd(8) +
                    formatMetric(s.div_br_patrim, 2).padEnd(6) +
                    formatMetric(s.graham_price, 2).padEnd(9) +
                    formatMetric(s.bazin_price, 2).padEnd(9) +
                    formatMetric(s.upside, 0, '%').padEnd(8) +
                    formatMetric(s.ev_ebit, 2).padEnd(8) +
                    formatMetric(displayScore, 1, '/10').padEnd(6) +
                    formatMetric(s.psr, 2).padEnd(6) +
                    formatMetric(s.peg_ratio === 999 ? null : s.peg_ratio, 2)
                );
            });
        } else {
            console.log('No assets found matching this category.');
        }
        console.log('\n');
    };

    printHeader('⭐ STARS - RENDA (Dividendos)', 'Histórico de proventos, lucro, payout e alavancagem.');
    printStocks(starIncome, 'income');

    printHeader('🚀 STARS - CRESCIMENTO (Qualidade + Crescimento)', 'Liquidity > 300k, CAGR >= 8%, ROE >= 12%, ROIC >= 10%');
    printStocks(starGrowth, 'growth');

    printHeader('📉 STARS - VALOR (Desconto Patrimonial)', 'Liquidity > 300k, P/L <= 12, P/VP <= 1.5, Graham Upside > 0%');
    printStocks(starValue, 'value');

    // OPPORTUNITIES
    console.log('--- 📈 OPPORTUNITIES (Profitable & Value) ---');
    console.log('Criteria: Profitable (P/L>0) OR Deep Value (P/VP<0.8). No Junk.');
    console.log('-'.repeat(105));
    console.log(
        'Ticket'.padEnd(8) +
        'Price'.padEnd(9) +
        'P/VP'.padEnd(6) +
        'DY%'.padEnd(7) +
        'DY Ref%'.padEnd(9) +
        'CAGR%'.padEnd(8) +
        'D/Eq'.padEnd(6) +
        'Graham'.padEnd(9) +
        'Bazin'.padEnd(9) +
        'Upside'.padEnd(8) +
        'EV/EBIT'.padEnd(8) +
        'Score'.padEnd(6) +
        'PSR'.padEnd(6) +
        'PEG'
    );
    console.log('-'.repeat(110));

    printStocks(opportunityStocks, null, opportunityStocks.length);
    console.log(`Total Opportunities found: ${opportunityStocks.length}`);
    console.log('\n');

    // --- FII DISPLAY ---
    console.log('--- 🏘️  TOP FIIs (Real Estate) ---');
    console.log('Criteria: Score System (0-10), Type Separation, Safety Checks.');
    console.log('-'.repeat(115));
    console.log(
        'Ticker'.padEnd(8) +
        'Type'.padEnd(10) +
        'Price'.padEnd(9) +
        'P/VP'.padEnd(8) +
        'DY(%)'.padEnd(9) +
        'vs CDI'.padEnd(12) +
        'CapRate'.padEnd(8) +
        'Vacancy'.padEnd(9) +
        'Score'.padEnd(7) +
        'Liquidity'
    );
    console.log('-'.repeat(115));

    if (fiis.length > 0) {
        fiis.slice(0, 15).forEach(f => {
            let typeDisplay = f.type || 'N/A';
            console.log(
                f.ticker.padEnd(8) +
                typeDisplay.padEnd(10) +
                formatMetric(f.price, 2).padEnd(9) +
                formatMetric(f.p_vp, 2).padEnd(8) +
                formatMetric(f.dy, 2, '%').padEnd(9) +
                formatMetric(f.yield_spread_cdi, 2, ' p.p.').padEnd(12) +
                formatMetric(f.cap_rate, 1, '%').padEnd(8) +
                formatMetric(f.vacancy, 1, '%').padEnd(9) +
                formatMetric(f.score, 1, '/10').padEnd(7) +
                formatLiquidity(f.liquidity)
            );
        });
        console.log(`\nTotal FIIs found: ${fiis.length}`);
    } else {
        console.log('No FIIs found matching criteria.');
    }
    console.log('\n');

    // --- ETF DISPLAY ---
    console.log('--- 📊 POPULAR ETFs ---');
    console.log('-'.repeat(80));
    etfs.forEach(e => {
        console.log(`${e.ticker.padEnd(8)} | Price: R$ ${formatMetric(e.price, 2).padEnd(8)} | Liquidity (R$): ${formatLiquidity(e.liquidity)}`);
    });
    console.log('\n');
    console.log('================================================================================');
}

main().catch(() => {
    process.exitCode = 1;
});
