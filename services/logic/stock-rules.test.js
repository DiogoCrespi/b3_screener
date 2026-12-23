const { test, describe } = require('node:test');
const assert = require('node:assert');
const { analyzeStock } = require('./stock-rules');

function observedIncome(referenceYield, positiveYears = 3) {
    return {
        reference_yield: referenceYield,
        yield_12m: referenceYield,
        annual_yields: [referenceYield, referenceYield, referenceYield],
        positive_years: positiveYears,
        source: 'yahoo',
        as_of: '2026-12-22'
    };
}

describe('stock-rules logic', () => {
    describe('analyzeStock', () => {
        const defaultSelic = 10;
        const defaultStock = {
            ticker: 'TEST3',
            cotacao: 20,
            pl: 10,
            p_vp: 1,
            psr: 1,
            dividend_yield: 5,
            ev_ebit: 5,
            mrg_ebit: 20,
            mrg_liq: 15,
            roic: 12,
            roe: 14,
            liq_2meses: 2000000,
            div_br_patrim: 0.5,
            cresc_5a: 10,
            payout: 50,
            income_evidence: observedIncome(5)
        };

        test('should calculate Graham Fair Value correctly', () => {
            // graham = cotacao * sqrt(22.5 / (pl * p_vp))
            // 20 * sqrt(22.5 / (10 * 1)) = 20 * sqrt(2.25) = 20 * 1.5 = 30
            const result = analyzeStock(defaultStock, defaultSelic);
            assert.strictEqual(result.graham_price, 30);
            assert.strictEqual(result.upside, 50); // (30-20)/20 * 100 = 50%
        });

        test('should handle zero or negative P/L or P/VP in Graham calculation', () => {
            const stockPLZero = { ...defaultStock, pl: 0 };
            assert.strictEqual(analyzeStock(stockPLZero, defaultSelic).graham_price, 0);

            const stockPLNeg = { ...defaultStock, pl: -5 };
            assert.strictEqual(analyzeStock(stockPLNeg, defaultSelic).graham_price, 0);

            const stockPVPZero = { ...defaultStock, p_vp: 0 };
            assert.strictEqual(analyzeStock(stockPVPZero, defaultSelic).graham_price, 0);
        });

        test('should calculate Bazin Price correctly', () => {
            // YIELD_THRESHOLD = max(6, 10 * 0.5) = 6
            // dps = (5/100) * 20 = 1
            // bazin_price = 1 / (6/100) = 16.666...
            const result = analyzeStock(defaultStock, defaultSelic);
            assert.ok(Math.abs(result.bazin_price - 16.666) < 0.01);
            assert.ok(Math.abs(result.bazin_upside - (-16.666)) < 0.01);
        });

        test('should use 6% as minimum Bazin yield threshold', () => {
            const lowSelic = 4; // threshold = max(6, 2) = 6
            const result = analyzeStock(defaultStock, lowSelic);
            assert.ok(Math.abs(result.bazin_price - 16.666) < 0.01);
        });

        test('should use half of Selic if it is above 12%', () => {
            const highSelic = 14; // threshold = max(6, 7) = 7
            // dps = 1, bazin = 1 / 0.07 = 14.28
            const result = analyzeStock(defaultStock, highSelic);
            assert.ok(Math.abs(result.bazin_price - 14.28) < 0.01);
        });

        describe('Strategies', () => {
            test('should identify QUALITY stocks', () => {
                const qualityStock = {
                    ...defaultStock,
                    mrg_liq: 11,
                    div_br_patrim: 0.8,
                    cresc_5a: 6,
                    roe: 16,
                    roic: 11
                };
                const result = analyzeStock(qualityStock, defaultSelic);
                assert.ok(result.strategies.includes('QUALITY'));
            });

            test('should identify DIVIDEND stocks', () => {
                const dividendStock = {
                    ...defaultStock,
                    dividend_yield: 8, // > threshold 6
                    income_evidence: observedIncome(8),
                    mrg_liq: 11,
                    cresc_5a: 1,
                    payout: 80
                };
                const result = analyzeStock(dividendStock, defaultSelic);
                assert.ok(result.strategies.includes('DIVIDEND'));
            });

            test('should identify VALUE stocks', () => {
                const valueStock = {
                    ...defaultStock,
                    pl: 8,
                    p_vp: 0.8
                };
                const result = analyzeStock(valueStock, defaultSelic);
                assert.ok(result.strategies.includes('VALUE'));
            });

            test('should identify GROWTH stocks', () => {
                const growthStock = {
                    ...defaultStock,
                    cresc_5a: 16,
                    roe: 11
                };
                const result = analyzeStock(growthStock, defaultSelic);
                assert.ok(result.strategies.includes('GROWTH'));
            });

            test('should identify MAGIC stocks', () => {
                const magicStock = {
                    ...defaultStock,
                    roic: 16,
                    ev_ebit: 8
                };
                const result = analyzeStock(magicStock, defaultSelic);
                assert.ok(result.strategies.includes('MAGIC'));
            });

            test('should identify BAZIN safe stocks', () => {
                const bazinSafeStock = {
                    ...defaultStock,
                    dividend_yield: 7,
                    income_evidence: observedIncome(7),
                    div_br_patrim: 0.5,
                    liq_2meses: 200000,
                    cresc_5a: 1
                };
                const result = analyzeStock(bazinSafeStock, defaultSelic);
                assert.ok(result.strategies.includes('BAZIN'));
            });

            test('should identify TURNAROUND stocks', () => {
                const turnaroundStock = {
                    ...defaultStock,
                    pl: -5,
                    mrg_ebit: 5,
                    cotacao: 5
                };
                const result = analyzeStock(turnaroundStock, defaultSelic);
                assert.ok(result.strategies.includes('TURNAROUND'));
            });
        });

        describe('Scoring System', () => {
            test('should accumulate points for various metrics', () => {
                const greatStock = {
                    ticker: 'GOOD3',
                    cotacao: 10,
                    pl: 5,
                    p_vp: 0.5,
                    ev_ebit: 4,
                    psr: 1,
                    roe: 12,
                    roic: 10,
                    mrg_liq: 15,
                    dividend_yield: 7,
                    income_evidence: observedIncome(7),
                    cresc_5a: 10,
                    div_br_patrim: 0.5,
                    liq_2meses: 2000000,
                    payout: 40
                };
                const result = analyzeStock(greatStock, defaultSelic);
                assert.strictEqual(result.score, 10);
            });

            test('should penalize negative growth', () => {
                const badGrowthStock = { ...defaultStock, cresc_5a: -10 };
                const resultNormal = analyzeStock(defaultStock, defaultSelic);
                const resultBad = analyzeStock(badGrowthStock, defaultSelic);
                assert.strictEqual(resultBad.score, resultNormal.score - 3);
            });

            test('should penalize unsustainable payout', () => {
                const unsustainableStock = { ...defaultStock, payout: 110 };
                const result = analyzeStock(unsustainableStock, defaultSelic);
                const normalResult = analyzeStock(defaultStock, defaultSelic);
                // payout 50 gives +2. payout 110 gives -4. Difference is -6.
                assert.strictEqual(result.score, normalResult.score - 6);
            });
        });

        describe('Category', () => {
            test('should assign STAR_GROWTH category for high scoring growing stocks', () => {
                const starStock = {
                    ...defaultStock,
                    roe: 20,
                    roic: 20,
                    pl: 5,
                    p_vp: 0.8,
                    cresc_5a: 10
                };
                const result = analyzeStock(starStock, defaultSelic);
                assert.strictEqual(result.category, 'STAR_GROWTH');
                assert.strictEqual(result.is_star_growth, true);
            });

            test('should assign STAR_INCOME category for high scoring dividend stocks', () => {
                const incomeStock = {
                    ...defaultStock,
                    roe: 12,
                    pl: 8,
                    dividend_yield: 8, // > threshold 6
                    income_evidence: observedIncome(8),
                    payout: 50,
                    div_br_patrim: 0.5
                };
                const result = analyzeStock(incomeStock, defaultSelic);
                assert.strictEqual(result.category, 'STAR_INCOME');
                assert.strictEqual(result.is_star_income, true);
            });

            test('should assign STAR_VALUE category for high scoring value stocks', () => {
                const valueStock = {
                    ...defaultStock,
                    pl: 5,
                    p_vp: 0.8,
                    dividend_yield: 2, // low yield, not income star
                    cresc_5a: 2, // low growth, not growth star
                    cotacao: 10 // Graham price = 10 * sqrt(22.5 / (5 * 0.8)) = 10 * sqrt(5.625) = 23.7 (upside > 0)
                };
                const result = analyzeStock(valueStock, defaultSelic);
                assert.strictEqual(result.category, 'STAR_VALUE');
                assert.strictEqual(result.is_star_value, true);
            });

            test('should NOT assign STAR if payout is unsustainable', () => {
                const highPayoutStock = {
                    ...defaultStock,
                    roe: 20,
                    payout: 110
                };
                const result = analyzeStock(highPayoutStock, defaultSelic);
                assert.strictEqual(result.is_star_income, false);
                assert.strictEqual(result.is_star_growth, false);
                assert.strictEqual(result.is_star_value, false);
            });

            test('should assign OPPORTUNITY for decent but not star stocks', () => {
                const oppStock = {
                    ...defaultStock,
                    pl: 12,
                    p_vp: 1.5,
                    ev_ebit: 9,
                    psr: 2.5,
                    roe: 8,
                    roic: 8,
                    mrg_liq: 12,
                    liq_2meses: 500000,
                    div_br_patrim: 1.5,
                    cresc_5a: 5,
                    payout: 25,
                    dividend_yield: 5,
                    income_evidence: observedIncome(5),
                    cotacao: 20
                };
                const result = analyzeStock(oppStock, defaultSelic);
                assert.strictEqual(result.category, 'OPPORTUNITY');
            });

            describe('Specialized Scores', () => {
                test('should calculate specialized scores correctly', () => {
                    const testStock = {
                        ...defaultStock,
                        cotacao: 10,
                        pl: 10,
                        p_vp: 1.0,
                        dividend_yield: 8.0,
                        income_evidence: observedIncome(8),
                        cresc_5a: 10.0,
                        roe: 15.0
                    };
                    const result = analyzeStock(testStock, defaultSelic);
                    assert.strictEqual(result.score_income, 9.67);
                    assert.strictEqual(result.score_growth, 7.5);
                    assert.strictEqual(result.score_value, 7.5);
                });

                test('should apply penalty in Value Score if divida_ebitda > 3.5 or dividends_last_3_years === 0', () => {
                    const highDebtStock = {
                        ...defaultStock,
                        pl: 10,
                        p_vp: 1.0,
                        divida_ebitda: 4.0,
                        dividends_last_3_years: 5
                    };
                    const resultDebt = analyzeStock(highDebtStock, defaultSelic);
                    assert.ok(resultDebt.score_value < 5.0);

                    const zeroDivStock = {
                        ...defaultStock,
                        pl: 10,
                        p_vp: 1.0,
                        divida_ebitda: 1.0,
                        dividends_last_3_years: 0
                    };
                    const resultDiv = analyzeStock(zeroDivStock, defaultSelic);
                    assert.ok(resultDiv.score_value < 5.0);
                });
            });
        });

        test('should calculate PEG ratio correctly', () => {
            const result = analyzeStock(defaultStock, defaultSelic);
            assert.strictEqual(result.peg_ratio, 10 / 10);

            const noGrowthStock = { ...defaultStock, cresc_5a: 0 };
            assert.strictEqual(analyzeStock(noGrowthStock, defaultSelic).peg_ratio, null);
        });

        describe('Detailed Strategy Rules', () => {
            describe('QUALITY Strategy', () => {
                test('should qualify via Capital Intensive path (ROE > 15, ROIC > 10)', () => {
                    const stock = {
                        ...defaultStock,
                        mrg_liq: 15, div_br_patrim: 0.5, cresc_5a: 6, // Base requirements
                        roe: 16, roic: 11
                    };
                    const result = analyzeStock(stock, defaultSelic);
                    assert.ok(result.strategies.includes('QUALITY'));
                });

                test('should qualify via High Efficiency path (ROE > 12, ROIC > 15)', () => {
                    const stock = {
                        ...defaultStock,
                        mrg_liq: 15, div_br_patrim: 0.5, cresc_5a: 6, // Base requirements
                        roe: 13, roic: 16
                    };
                    const result = analyzeStock(stock, defaultSelic);
                    assert.ok(result.strategies.includes('QUALITY'));
                });

                test('should fail if margins are too low', () => {
                    const stock = {
                        ...defaultStock,
                        mrg_liq: 10, // Threshold is > 10
                        div_br_patrim: 0.5, cresc_5a: 6,
                        roe: 20, roic: 20
                    };
                    const result = analyzeStock(stock, defaultSelic);
                    assert.ok(!result.strategies.includes('QUALITY'));
                });

                test('should fail if debt is too high', () => {
                    const stock = {
                        ...defaultStock,
                        mrg_liq: 15,
                        div_br_patrim: 1.0, // Threshold is < 1
                        cresc_5a: 6,
                        roe: 20, roic: 20
                    };
                    const result = analyzeStock(stock, defaultSelic);
                    assert.ok(!result.strategies.includes('QUALITY'));
                });
            });

            describe('DIVIDEND Strategy', () => {
                test('should detect HIGH_VOLATILITY if yield > 16%', () => {
                    const stock = {
                        ...defaultStock,
                        dividend_yield: 17
                    };
                    const result = analyzeStock(stock, defaultSelic);
                    assert.ok(result.strategies.includes('HIGH_VOLATILITY'));
                });

                test('does not waive the B3 payout ceiling for a company with high margins and ROE', () => {
                    const perenneStock = {
                        ...defaultStock,
                        dividend_yield: 8, // > 6
                        income_evidence: observedIncome(8),
                        mrg_liq: 16, // > 15 (Perenne condition)
                        roe: 13,     // > 12 (Perenne condition)
                        cresc_5a: 1,
                        payout: 95   // > 90 but <= 100
                    };
                    const result = analyzeStock(perenneStock, defaultSelic);
                    assert.strictEqual(result.income_status, 'PAYOUT_RISK');
                    assert.ok(!result.strategies.includes('DIVIDEND'));
                });

                test('should disqualifiy Perenne stocks if payout > 100%', () => {
                    const perenneStock = {
                        ...defaultStock,
                        dividend_yield: 8,
                        income_evidence: observedIncome(8),
                        mrg_liq: 16,
                        roe: 13,
                        cresc_5a: 1,
                        payout: 101
                    };
                    const result = analyzeStock(perenneStock, defaultSelic);
                    assert.ok(!result.strategies.includes('DIVIDEND'));
                });

                test('should disqualify standard stocks if payout > 90%', () => {
                    const standardStock = {
                        ...defaultStock,
                        dividend_yield: 8,
                        income_evidence: observedIncome(8),
                        mrg_liq: 12, // Not perenne (< 15)
                        roe: 10,
                        cresc_5a: 1,
                        payout: 91
                    };
                    const result = analyzeStock(standardStock, defaultSelic);
                    assert.ok(!result.strategies.includes('DIVIDEND'));
                });
            });

            describe('Payout Scoring Penalties', () => {
                const baseScoreStock = {
                   ...defaultStock,
                   // Set baseline to predictable values to isolate scoring
                   pl: 12, p_vp: 1.2, ev_ebit: 10, psr: 3, // No valuation points
                   roe: 9, roic: 9, mrg_liq: 9, // No efficiency points
                   dividend_yield: 2, // No yield point
                   income_evidence: observedIncome(2),
                   cresc_5a: 0, // No growth point
                   div_br_patrim: 1.2, liq_2meses: 50000, // No health points
                   payout: 0 // Reset payout
                };

                test('should give +2 for ideal payout (30-60)', () => {
                    const stock = { ...baseScoreStock, payout: 40 };
                    const result = analyzeStock(stock, defaultSelic);
                    // Base score 0 + 2 = 2
                    assert.strictEqual(result.score, 2);
                });

                test('should give +1 for acceptable payout (60-80)', () => {
                    const stock = { ...baseScoreStock, payout: 70 };
                    const result = analyzeStock(stock, defaultSelic);
                    assert.strictEqual(result.score, 1);
                });

                test('should penalize -1 for risky payout (80-90) if not perenne', () => {
                     const stock = { ...baseScoreStock, payout: 85, mrg_liq: 10 }; // Not perenne
                     const result = analyzeStock(stock, defaultSelic);
                     assert.strictEqual(result.score, -1);
                });

                test('should NOT penalize payout 80-90 if perenne', () => {
                     const stock = { ...baseScoreStock, payout: 85, mrg_liq: 16, roe: 13 }; // Perenne
                     // Perenne gets mrg_liq > 10 (+1) and roe > 10 (+1). Base score = 2.
                     // Payout > 80 check says: else if (s.payout > 80 && !isLikelyPerenne).
                     // So it should SKIP the penalty.
                     // Score should be 2.
                     const result = analyzeStock(stock, defaultSelic);
                     assert.strictEqual(result.score, 2);
                });

                test('should penalize -2 for high risk payout (>90)', () => {
                    const stock = { ...baseScoreStock, payout: 95 };
                    const result = analyzeStock(stock, defaultSelic);
                    assert.strictEqual(result.score, -2);
                });

                test('should penalize -4 for unsustainable payout (>100)', () => {
                    const stock = { ...baseScoreStock, payout: 105 };
                    const result = analyzeStock(stock, defaultSelic);
                    assert.strictEqual(result.score, -4);
                });

                test('should penalize -5 for extreme payout (>150)', () => {
                    const stock = { ...baseScoreStock, payout: 160 };
                    const result = analyzeStock(stock, defaultSelic);
                    assert.strictEqual(result.score, -5);
                });
            });
        });
    });

    describe('Edge Cases & Robustness', () => {
        test('should handle empty stock object gracefully', () => {
            const result = analyzeStock({}, 10);
            assert.strictEqual(result.graham_price, 0);
            assert.strictEqual(result.bazin_price, null);
            assert.strictEqual(result.score, 0);
            assert.deepStrictEqual(result.strategies, []);
        });

        test('should use default Selic (11.75) if undefined or null', () => {
            // With default selic 11.75 -> threshold = max(6, 5.875) = 6
            // Stock with yield 7 should pass threshold
            const stock = { dividend_yield: 7, cotacao: 100, pl: 8, payout: 56, p_vp: 1, div_br_patrim: 0.5,
                income_evidence: observedIncome(7) };
            const result = analyzeStock(stock, undefined);

            // bazin_price = dps / 0.06 = 7 / 0.06 = 116.66...
            assert.ok(result.bazin_price > 100);
            assert.strictEqual(result.bazin_upside > 0, true);

            const resultNull = analyzeStock(stock, null);
            assert.ok(resultNull.bazin_price > 100);
        });

        test('should handle missing numeric properties by defaulting to 0', () => {
            // Missing cotacao, pl, p_vp, dividend_yield
            const result = analyzeStock({ ticker: 'TEST' }, 10);
            assert.strictEqual(result.graham_price, 0);
            assert.strictEqual(result.bazin_price, null);
            assert.strictEqual(result.upside, 0);
            assert.strictEqual(result.bazin_upside, null);
        });

        test('should handle zero values preventing division by zero', () => {
            const stock = {
                cotacao: 10,
                pl: 0,
                p_vp: 0,
                dividend_yield: 0
            };
            const result = analyzeStock(stock, 10);

            // Graham: sqrt(22.5 / (0 * 0)) -> would be Infinity if not guarded
            // But code checks if (pl > 0 && p_vp > 0)
            assert.strictEqual(result.graham_price, 0);

            assert.strictEqual(result.bazin_price, null);
        });

        test('flags exceptionally high reference yields without treating them as dependable income', () => {
            const stock = {
                ticker: 'RISK11',
                cotacao: 10,
                pl: 2.5,
                p_vp: 1,
                dividend_yield: 20,
                mrg_liq: 15,
                cresc_5a: 5,
                div_br_patrim: 0.5,
                income_evidence: observedIncome(20),
                payout: 50
            };
            const result = analyzeStock(stock, 10); // threshold 6%

            assert.ok(result.strategies.includes('HIGH_VOLATILITY'));
            assert.strictEqual(result.income_status, 'YIELD_RISK');
            assert.notStrictEqual(result.risk_level, 'LOW');
            assert.strictEqual(result.bazin_price, null);
            assert.ok(!result.strategies.includes('DIVIDEND'));
        });

        test('should handle extreme payout ratios correctly in scoring', () => {
            const stock = { ticker: 'PAY1', payout: 200 };
            const result = analyzeStock(stock, 10);
            // Payout > 150 -> score -= 5
            // Base score 0. Score becomes -5. Min score is not clamped to 0? Code says score = Math.min(score, 10). It doesn't say max(score, 0).
            // Let's verify score can be negative.
            assert.ok(result.score <= 0);
        });
    });
});

describe('stock decision regressions', () => {
    test('gives no valuation points and no implied upside for invalid multiples', () => {
        for (const multiple of [undefined, null, 0, -1]) {
            const result = analyzeStock({
                cotacao: 20, pl: multiple, p_vp: multiple, ev_ebit: multiple, psr: multiple,
                dividend_yield: null, div_br_patrim: null, cresc_5a: null, payout: null
            }, 14);

            assert.strictEqual(result.pillars.valuation, 0);
            assert.strictEqual(result.pillars.safety, 0);
            assert.strictEqual(result.score_income, null);
            assert.strictEqual(result.score_value, 0);
            assert.strictEqual(result.yield_threshold, 7);
        }
    });

    test('accepts net cash on B3 stocks with positive equity but rejects negative US gross leverage', () => {
        const stock = { cotacao: 20, pl: 8, p_vp: 1, div_br_patrim: -0.5 };
        const b3 = analyzeStock(stock, 14);
        assert.strictEqual(b3.pillars.quality, 1);
        assert.strictEqual(b3.pillars.safety, 2);
        assert.ok(!b3.warnings.includes('NEGATIVE_OR_UNRELIABLE_DEBT_RATIO'));

        const us = analyzeStock(stock, 4, { market: 'US' });
        assert.strictEqual(us.pillars.quality, 0);
        assert.ok(us.warnings.includes('NEGATIVE_OR_UNRELIABLE_DEBT_RATIO'));
    });

    test('keeps growth scores increasing at the first revenue growth and ROE thresholds', () => {
        const baseline = analyzeStock({ cresc_5a: 4.9, roe: 9.9 }, 10);
        const atThresholds = analyzeStock({ cresc_5a: 5, roe: 10 }, 10);
        assert.ok(atThresholds.score_growth > baseline.score_growth);
    });

    test('reports the unadjusted price-to-earnings versus revenue growth proxy for US stocks', () => {
        const result = analyzeStock({ pl: 20, cresc_5a: 10 }, 4, { market: 'US' });
        assert.strictEqual(result.peg_ratio, 2);
    });

    test('does not treat an unknown payout as proof of dividend sustainability', () => {
        const stock = { cotacao: 20, pl: 8, p_vp: 1, div_br_patrim: 0.4, mrg_liq: 18, roe: 20,
            dividend_yield: 8, liq_2meses: 2000000, cresc_5a: 8, income_evidence: observedIncome(8) };
        const known = analyzeStock({ ...stock, payout: 64 }, 12);
        const unknown = analyzeStock({ ...stock, payout: null }, 12);
        assert.ok(known.strategies.includes('DIVIDEND'));
        assert.ok(!unknown.strategies.includes('DIVIDEND'));
        assert.strictEqual(unknown.income_status, 'PAYOUT_UNAVAILABLE');
        assert.strictEqual(unknown.pillars.safety, known.pillars.safety - 2);
        assert.strictEqual(unknown.data_quality, 'PARTIAL');
    });

    test('never promotes a company with negative equity and ROE to STAR', () => {
        const result = analyzeStock({
            ticker: 'AZUL3', cotacao: 23.5, pl: 1.93, p_vp: -2.29,
            roe: -119, roic: 8, mrg_liq: 2, mrg_ebit: 5,
            dividend_yield: 0, payout: 0, cresc_5a: 5,
            div_br_patrim: -1, liq_2meses: 10000000, psr: 0.5, ev_ebit: 4
        }, 14.25);

        assert.strictEqual(result.signal, 'DISTRESSED');
        assert.strictEqual(result.category, null);
        assert.ok(result.blockers.includes('NON_POSITIVE_EQUITY'));
    });

    test('routes extraordinary yield and payout to review instead of opportunity', () => {
        const result = analyzeStock({
            ticker: 'EVENT3', cotacao: 10, pl: 5, p_vp: 0.8,
            roe: 20, roic: 15, mrg_liq: 15, dividend_yield: 40,
            payout: 200, cresc_5a: 5, div_br_patrim: 0.5,
            liq_2meses: 2000000, psr: 1, ev_ebit: 6
        }, 14.25);

        assert.strictEqual(result.signal, 'REVIEW');
        assert.strictEqual(result.category, null);
        assert.ok(result.warnings.includes('EXTREME_TRAILING_YIELD'));
    });

    test('exposes independent analysis pillars', () => {
        const result = analyzeStock({
            ticker: 'GOOD3', cotacao: 20, pl: 7, p_vp: 0.9,
            roe: 22, roic: 17, mrg_liq: 18, dividend_yield: 9,
            payout: 55, cresc_5a: 12, div_br_patrim: 0.6,
            liq_2meses: 3000000, psr: 1, ev_ebit: 6
        }, 14.25);

        assert.deepStrictEqual(Object.keys(result.pillars), ['quality', 'valuation', 'income', 'safety']);
        assert.ok(result.overall_score >= 7);
        assert.strictEqual(result.signal, 'TOP_PICK');
    });
});

describe('dividend recurrence in B3 stocks', () => {
    const stock = {
        ticker: 'REND3', cotacao: 20, pl: 6, p_vp: 1.2, roe: 19, roic: 12, mrg_liq: 18,
        dividend_yield: 12, payout: 72, div_br_patrim: 0.5, cresc_5a: 5, liq_2meses: 20e6
    };

    test('preserves displayed trailing DY and uses the recurrent reference for Bazin and ranking', () => {
        const evidence = { ...observedIncome(5), yield_12m: 12, annual_yields: [12, 5, 4] };
        const result = analyzeStock({ ...stock, income_evidence: evidence }, 14);
        const recurring = analyzeStock({ ...stock, income_evidence: observedIncome(9) }, 14);

        assert.strictEqual(result.dividend_yield, 12);
        assert.strictEqual(result.income_reference_yield, 5);
        assert.ok(Math.abs(result.bazin_price - (20 * 5 / 7)) < 1e-10);
        assert.ok(!result.strategies.includes('BAZIN'));
        assert.ok(!result.is_star_income);
        assert.ok(recurring.pillars.income > result.pillars.income);
        assert.ok(recurring.score_income > result.score_income);
    });

    test('distinguishes missing history from verified zero and insufficient recurrence', () => {
        const missing = analyzeStock(stock, 14);
        const zero = analyzeStock({ ...stock, income_evidence: observedIncome(0, 0) }, 14);
        const irregular = analyzeStock({ ...stock, income_evidence: observedIncome(8, 1) }, 14);
        assert.strictEqual(missing.income_reference_yield, null);
        assert.strictEqual(missing.income_status, 'UNCONFIRMED');
        assert.strictEqual(missing.data_quality, 'PARTIAL');
        assert.strictEqual(missing.score_income, null);
        assert.strictEqual(zero.income_reference_yield, 0);
        assert.strictEqual(zero.income_status, 'NOT_RECURRENT');
        assert.strictEqual(irregular.income_status, 'NOT_RECURRENT');
        for (const result of [missing, zero, irregular]) {
            assert.strictEqual(result.bazin_price, null);
            assert.ok(!result.is_star_income);
        }
    });

    test('blocks the income signal when EBITDA coverage or trailing profit cannot support it', () => {
        const result = analyzeStock({ ...stock, income_evidence: observedIncome(9), divida_ebitda: 4.1 }, 14);
        const impaired = analyzeStock({ ...stock, income_evidence: observedIncome(9), pl: -8 }, 14);
        const unknown = analyzeStock({ ...stock, income_evidence: observedIncome(9), div_br_patrim: null }, 14);
        assert.strictEqual(result.income_status, 'LEVERAGE_RISK');
        assert.ok(result.warnings.includes('HIGH_NET_DEBT_EBITDA'));
        assert.notStrictEqual(result.risk_level, 'LOW');
        assert.strictEqual(impaired.income_status, 'PAYOUT_RISK');
        assert.strictEqual(unknown.income_status, 'LEVERAGE_UNAVAILABLE');
        for (const item of [result, impaired, unknown]) {
            assert.strictEqual(item.bazin_price, null);
            assert.ok(!item.strategies.includes('DIVIDEND'));
            assert.ok(!item.is_star_income);
        }
    });

    test('uses financial criteria for explicit bank and insurer tickers only', () => {
        const financial = {
            ...stock, mrg_liq: 0, roic: 0, roe: 22, p_vp: 0.9, div_br_patrim: null, divida_ebitda: null,
            income_evidence: observedIncome(8)
        };
        const bank = analyzeStock({ ...financial, ticker: 'ITUB4' }, 14);
        const insurer = analyzeStock({ ...financial, ticker: 'BBSE3' }, 14);
        const industrial = analyzeStock(financial, 14);
        for (const item of [bank, insurer]) {
            assert.strictEqual(item.eligibility, 'ELIGIBLE');
            assert.ok(item.strategies.includes('DIVIDEND'));
            assert.ok(item.financial_capital_not_assessed);
            assert.ok(item.warnings.includes('FINANCIAL_CAPITAL_NOT_ASSESSED'));
            assert.notStrictEqual(item.risk_level, 'LOW');
        }
        assert.ok(industrial.blockers.includes('NON_POSITIVE_MARGIN'));
        assert.strictEqual(industrial.signal, 'DISTRESSED');
    });
});
