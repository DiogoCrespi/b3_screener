const axios = require('axios');
const cheerio = require('cheerio');
const { normalizeText } = require('./logic/analysis-utils');
const { parseBrazilianNumber } = require('./parse-br-number');

function parseDate(text) {
    const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
    if (!match) return null;
    const [, day, month, year] = match;
    const iso = `${year}-${month}-${day}`;
    const timestamp = Date.parse(iso);
    return Number.isFinite(timestamp) && new Date(timestamp).toISOString().startsWith(iso) ? iso : null;
}

/**
 * Fetches metadata and full data for a FII/Fiagro/Infra/Stock from Investidor10
 * @param {string} ticker - Asset ticker (e.g., 'RZAG11', 'PETR4')
 * @returns {Promise<Object>} - Metadata object
 */
async function getAssetMetadata(ticker, assetType) {
    const symbol = ticker.toLowerCase();
    const stockPaths = [`acoes/${symbol}/`];
    const fundPaths = [`fiis/${symbol}/`, `fiagros/${symbol}/`, `fi-infra/${symbol}/`];
    const paths = assetType === 'stock' || (assetType == null && !symbol.endsWith('11')) ? stockPaths
        : assetType === 'fund' ? fundPaths : [...fundPaths, ...stockPaths];

    const headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Referer': 'https://investidor10.com.br/',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
        'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
        'Connection': 'keep-alive',
        'Upgrade-Insecure-Requests': '1'
    };

    for (const path of paths) {
        try {
            const url = `https://investidor10.com.br/${path}`;
            const response = await axios.get(url, { headers, timeout: 10000 });

            const $ = cheerio.load(response.data);
            const metadata = {
                ticker: ticker.toUpperCase(),
                type: null,
                segment: null,
                mandate: null,
                price: null,
                dy: null,
                p_vp: null,
                liquidity: null,
                market_cap: null,
                last_dividend: null,
                vacancy: null,
                data_com: null,
                data_pagamento: null,
                divida_ebitda: null,
                dividends_last_3_years: null
            };

            $('.desc').each((i, el) => {
                const name = $(el).find('.name').first().text().trim().toUpperCase();
                const value = $(el).find('.value span').first().text().trim();

                if (name === 'ÚLTIMO RENDIMENTO') metadata.last_dividend = parseBrazilianNumber(value);
                else if (name === 'TIPO DE FUNDO') metadata.type = value;
                else if (name === 'SEGMENTO') metadata.segment = value;
                else if (name === 'MANDATO') metadata.mandate = value;
                else if (name === 'VACÂNCIA') metadata.vacancy = parseBrazilianNumber(value);
                else if (name === 'VALOR DE MERCADO') metadata.market_cap = parseBrazilianNumber(value);
            });

            $('.cell').each((i, el) => {
                const cell = $(el);
                const label = normalizeText(cell.find('.title,.name').first().text());
                const value = cell.find('.detail-value').first().text() || cell.find('.value').first().text();
                if (label === 'valor de mercado') {
                    metadata.market_cap = parseBrazilianNumber(value) ?? metadata.market_cap;
                } else if (['divida liquida ebitda', 'div liq ebitda'].includes(label)) {
                    metadata.divida_ebitda = parseBrazilianNumber(value);
                }
            });

            const debtIndicator = $('[data-indicator][data-current-value]').filter((_, element) =>
                normalizeText($(element).attr('data-indicator')) === 'divida liquida ebitda'
            ).first();
            const debtValue = debtIndicator.attr('data-current-value')?.trim();
            if (/^[+-]?\d+(?:\.\d+)?$/.test(debtValue ?? '') && Number.isFinite(Number(debtValue))) {
                metadata.divida_ebitda = Number(debtValue);
            }

            const dividendTable = $('table').filter((i, el) => {
                const header = normalizeText($(el).find('thead').text());
                return header.includes('data com') && header.includes('pagamento');
            }).first();

            if (dividendTable.length > 0) {
                const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
                const year = Number(today.slice(0, 4));
                const cutoff = `${year - 3}${today.slice(4)}`;
                metadata.dividends_last_3_years = 0;
                dividendTable.find('tbody tr').each((i, tr) => {
                    const rowTds = $(tr).find('td');
                    const type = normalizeText(rowTds.eq(0).text());
                    if (!/^(dividendos?|rendimentos?|jscp|jcp|juros sobre (o )?capital proprio)$/.test(type)) return;
                    const dateCom = rowTds.eq(1).text().trim();
                    const reference = parseDate(dateCom);
                    if (reference === null) return;

                    const payment = rowTds.eq(2).text().trim();
                    const paymentDate = parseDate(payment);
                    if (metadata.data_com === null) {
                        metadata.data_com = dateCom;
                        metadata.data_pagamento = paymentDate ? payment : null;
                        metadata.last_dividend ??= parseBrazilianNumber(rowTds.eq(3).text());
                    }
                    if (paymentDate !== null && paymentDate >= cutoff && paymentDate <= today) metadata.dividends_last_3_years++;
                });
            }

            const parseCardValue = labels => {
                const card = $('._card').filter((i, el) => {
                    const header = normalizeText($(el).find('._card-header').text()).replace(`${symbol} `, '');
                    return labels.includes(header);
                }).first();
                const preferred = card.find('._card-body span.value').first();
                return parseBrazilianNumber(preferred.text() || card.find('._card-body span').first().text());
            };

            metadata.price = parseCardValue(['cotacao']);
            metadata.dy = parseCardValue(['dy', 'dy 12m', 'dividend yield']);
            metadata.p_vp = parseCardValue(['p vp']);
            metadata.liquidity = parseCardValue(['liquidez diaria']);
            metadata.vacancy ??= parseCardValue(['vacancia']);

            if (metadata.type || metadata.price > 0 || metadata.data_com) {
                return { ...metadata, data_source: 'investidor10', collected_at: new Date().toISOString() };
            }

        } catch (error) {
            if (error.response && error.response.status !== 404 && error.response.status !== 403) {
                console.warn(`Error fetching ${ticker} on path ${path}: ${error.message}`);
            }
        }
    }

    return {
        ticker: ticker.toUpperCase(),
        type: null, segment: null, mandate: null,
        price: null, dy: null, p_vp: null, liquidity: null, last_dividend: null, vacancy: null,
        data_com: null, data_pagamento: null, market_cap: null,
        divida_ebitda: null, dividends_last_3_years: null
    };
}

/**
 * Fetches metadata for multiple assets with rate limiting
 * @param {string[]} tickers - Array of asset tickers
 * @param {number} delayMs - Delay between requests
 * @returns {Promise<Object>} - Object mapping ticker to metadata
 */
async function getMultipleAssetMetadata(tickers, delayMs = 200, assetType) {
    const results = {};
    console.log(`📡 Fetching metadata for ${tickers.length} assets...`);

    const CONCURRENCY_LIMIT = 5;
    const queue = [...tickers];
    const total = tickers.length;
    let completed = 0;

    const worker = async () => {
        while (queue.length > 0) {
            const ticker = queue.shift();
            const metadata = await getAssetMetadata(ticker, assetType);
            if (metadata.data_source) results[ticker] = metadata;

            completed++;
            if (completed % 10 === 0 || completed === total) {
                console.log(`   Progress: ${completed}/${total}...`);
            }

            if (queue.length > 0 && delayMs > 0) {
                await new Promise(resolve => setTimeout(resolve, delayMs));
            }
        }
    };

    const workers = [];
    for (let i = 0; i < Math.min(CONCURRENCY_LIMIT, tickers.length); i++) {
        workers.push(worker());
    }

    await Promise.all(workers);

    return results;
}

module.exports = {
    getAssetMetadata,
    getFiiMetadata: ticker => getAssetMetadata(ticker, 'fund'),
    getMultipleFiiMetadata: (tickers, delayMs) => getMultipleAssetMetadata(tickers, delayMs, 'fund'),
    getMultipleAssetMetadata
};
