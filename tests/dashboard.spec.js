const { test, expect } = require('@playwright/test');
const path = require('path');
const { pathToFileURL } = require('node:url');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');

test.describe('B3 Screener Dashboard E2E Tests', () => {
  let fileUrl;

  test.beforeAll(() => {
    const absolutePath = path.resolve(__dirname, '../index.html');
    fileUrl = `file://${absolutePath.replace(/\\/g, '/')}`;
  });

  test.beforeEach(({ page }) => {
    page.on('console', msg => console.log('PAGE LOG:', msg.text()));
    page.on('pageerror', err => console.log('PAGE ERROR:', err.message));
  });

  test('should load dashboard header and macroeconomic metrics', async ({ page }) => {
    await page.goto(fileUrl);

    // Verify Title
    await expect(page).toHaveTitle('B3 Screener Mobile');

    // Verify Headings
    const h1 = page.locator('header h1');
    await expect(h1).toHaveText('🚀 B3 Screener');

    // Verify macroeconomic cards are loaded (Dólar, Selic)
    const metricCards = page.locator('.metric-card');
    await expect(metricCards).toHaveCount(2);

  });

  test('should switch tabs and update active content', async ({ page }) => {
    await page.goto(fileUrl);

    // Default tab (Ações) should be active
    const activeTab = page.locator('.tab-btn.active');
    await expect(activeTab).toHaveAttribute('data-tab', 'stocks');

    const stockContainer = page.locator('#content-stocks');
    await expect(stockContainer).toBeVisible();

    // Switch to Bola de Neve tab
    const snowballTabBtn = page.locator('.tab-btn[data-tab="snowball"]');
    await snowballTabBtn.click();
    await expect(page.locator('.tab-btn.active')).toHaveAttribute('data-tab', 'snowball');

    const snowballContainer = page.locator('#content-snowball');
    await expect(snowballContainer).toBeVisible();

    // Switch to ETFs tab
    const etfTabBtn = page.locator('.tab-btn[data-tab="etfs"]');
    await etfTabBtn.click();
    await expect(page.locator('.tab-btn.active')).toHaveAttribute('data-tab', 'etfs');

    const etfContainer = page.locator('#content-etfs');
    await expect(etfContainer).toBeVisible();
  });

  test('should filter cards using the search input', async ({ page }) => {
    await page.goto(fileUrl);

    // Click search icon button to display input
    const searchIconBtn = page.locator('button.btn-icon', { hasText: '🔍' });
    await searchIconBtn.click();

    const searchInput = page.locator('#searchInput');
    await expect(searchInput).toBeVisible();

    // Count initial visible stock cards
    const initialCardsCount = await page.locator('#content-stocks .stock-card').count();
    expect(initialCardsCount).toBeGreaterThan(0);

    // Type a specific ticker like 'PETR4' in search
    await searchInput.fill('PETR4');
    await page.waitForTimeout(200);

    // Verify search results are highlighted/active
    const searchCount = page.locator('#searchCount');
    await expect(searchCount).not.toBeEmpty();
  });

  test('should toggle theme classes on select change', async ({ page }) => {
    await page.goto(fileUrl);

    // Check if theme selector is present
    const themeSelect = page.locator('#themeBtn');
    await expect(themeSelect).toBeVisible();

    // Change value to Seline Light
    await themeSelect.selectOption('theme-seline-light');

    // Verify body class is updated
    const body = page.locator('body');
    const hasSelineTheme = await body.evaluate(el => el.classList.contains('theme-seline-light'));
    expect(hasSelineTheme).toBe(true);
  });

  test('should expand card details when clicked', async ({ page }) => {
    await page.goto(fileUrl);

    // Find the first visible stock card
    const firstCard = page.locator('#content-stocks .stock-card').first();
    await expect(firstCard).toBeVisible();

    // Clicking it should toggle display details
    const detailsContainer = firstCard.locator('.card-details');
    await firstCard.click();
    await expect(detailsContainer).toBeVisible();
  });

  test('preserves zero, negative and missing B3 metrics in cards', async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      let data;
      Object.defineProperty(window, 'INVEST_DATA', {
        get: () => data,
        set: value => {
          data = value;
          data.stocks.forEach(stock => Object.assign(stock, {
            dividend_yield: null,
            p_vp: null,
            graham_price: 10,
            bazin_price: null,
            payout: 0,
            upside: -12.5,
            yield_threshold: 7.25,
          }));
          data.fiis.forEach(fund => Object.assign(fund, {
            p_vp: null, pvp: null, dy: null, vacancy: 0, market_cap: null, liquidity: null,
            income_evidence: null, income_thesis: 'UNAVAILABLE',
          }));
          data.etfs.forEach(etf => Object.assign(etf, {
            dy: 0, variation_12m: null, low_52w: null, high_52w: null,
          }));
        },
      });
    });

    await page.goto(fileUrl, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('DY de referência para Bazin: 7.25%')).toBeVisible();
    const stock = page.locator('.stock-card.stock-equity').first();
    await expect(stock.getByText('DY N/A', { exact: true })).toBeVisible();
    await expect(stock.getByText('Bazin: N/A', { exact: true })).toBeVisible();
    await expect(stock.locator('.detail-row', { hasText: 'Upside Graham' })).toHaveText('Upside Graham-12.50%');
    await expect(stock.locator('.detail-row', { hasText: 'Payout' })).toHaveText('Payout0%');

    const fund = page.locator('#content-fiis .stock-card.fii').first();
    await expect(fund.getByText('P/VP N/A', { exact: true })).toHaveCount(1);
    await expect(fund.locator('.detail-row', { hasText: 'Vacância' })).toContainText('0.0%');
    await expect(fund.locator('.detail-row', { hasText: 'V. Mercado' })).toContainText('N/A');
    const snowball = page.locator('.snowball-card').first();
    await expect(snowball).toContainText('Estimativa de reinvestimento indisponível');

    const etf = page.locator('#content-etfs .etf-card').first();
    await expect(etf.getByText('DY 0.00%', { exact: true })).toHaveCount(1);
    await expect(etf.locator('.detail-row', { hasText: 'Var. 12m' })).toContainText('N/A');
    expect(errors).toEqual([]);
  });

  test('filters FIIs by historical income relative to CDI and displays its basis', async ({ page }) => {
    await page.addInitScript(() => {
      let data;
      Object.defineProperty(window, 'INVEST_DATA', {
        get: () => data,
        set: value => {
          data = value;
          data.economy.cdi = 13.65;
          data.fiis.forEach(fund => Object.assign(fund, {
            dy: 22, income_evidence: null, income_thesis: 'UNAVAILABLE', yield_spread_cdi: null,
          }));
          Object.assign(data.fiis.find(fund => fund.type === 'TIJOLO'), {
            income_evidence: { reference_yield: 14.2 },
            income_thesis: 'ABOVE_CDI',
            yield_spread_cdi: 0.55,
          });
        },
      });
    });
    await page.goto(fileUrl, { waitUntil: 'domcontentloaded' });
    await page.locator('.tab-btn[data-tab="fiis"]').click();
    await page.getByRole('button', { name: 'Renda histórica acima do CDI' }).click();
    await expect(page.locator('#content-fiis .stock-card:visible')).toHaveCount(1);
    const selected = page.locator('#content-fiis .stock-card:visible').first();
    await selected.click();
    await expect(selected.getByText('14.20%', { exact: true })).toBeVisible();
    await expect(selected.getByText('+0.55 p.p.', { exact: true })).toBeVisible();
  });

  test('keeps US prices in dollars when the exchange rate is missing', async ({ page }) => {
    await page.addInitScript(() => {
      let data;
      Object.defineProperty(window, 'INVEST_DATA_US', {
        get: () => data,
        set: value => {
          data = value;
          data.economy.dollar = null;
          data.stocks.forEach(stock => Object.assign(stock, {
            graham_price: 0, upside: 0, bazin_price: 0, bazin_upside: 0,
          }));
        },
      });
    });

    await page.goto(pathToFileURL(path.resolve(__dirname, '../us.html')).href, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#currencySelect option[value="BRL"]')).toBeDisabled();
    const stock = page.locator('#grid .card').first();
    await expect(stock).toContainText('US$');
    await expect(stock).not.toContainText('R$');
    await expect(stock).toContainText('Preço justo Graham');
    await expect(stock).not.toContainText('— (+0%)');
    await page.locator('.tab-btn[data-tab="etfs"]').click();
    await expect(page.locator('#priceFilter')).toBeHidden();
  });

  test('omits a winner and reports missing historical averages in the CSV', async ({ page }) => {
    const root = path.resolve(__dirname, '..');
    const window = {};
    runInNewContext(readFileSync(path.join(root, 'history-data.js'), 'utf8'), { window });
    const data = window.B3_HISTORY_DATA;
    const { PETR4, VALE3 } = data.series.stock;
    const [fundTicker, fund] = Object.entries(data.series.fund)[0];
    data.series = { stock: { PETR4, VALE3 }, fund: { [fundTicker]: fund } };
    const pvpPosition = data.fields.stock.indexOf('pvp');
    PETR4.v.forEach(point => { point[pvpPosition] = 0; });
    VALE3.v.forEach(point => { point[pvpPosition] = 1.25; });
    await page.route('**/*', route => {
      const request = new URL(route.request().url());
      if (request.hostname === 'api.rss2json.com') return route.fulfill({ json: { status: 'ok', items: [] } });
      if (request.hostname !== 'screener.test') return route.abort();
      if (request.pathname === '/history-data.js') {
        return route.fulfill({ contentType: 'text/javascript', body: `window.B3_HISTORY_DATA = ${JSON.stringify(data)};` });
      }
      const assets = ['/history-dashboard.html', '/assets/history-dashboard.js', '/assets/history-dashboard.css'];
      return assets.includes(request.pathname) ? route.fulfill({ path: path.join(root, request.pathname) }) : route.abort();
    });
    await page.addInitScript(() => {
      URL.createObjectURL = blob => {
        window.exportedCsv = blob.text();
        return 'blob:captured';
      };
      HTMLAnchorElement.prototype.click = () => {};
    });

    await page.goto('http://screener.test/history-dashboard.html', { waitUntil: 'domcontentloaded' });
    await page.locator('#assetSearch').fill('PETR4');
    await page.locator('#assetSearch').press('Enter');
    await expect(page.locator('#insightsCard')).toContainText('P/VP Médio: N/D');
    await page.locator('#compareAsset').selectOption('VALE3');
    const row = page.locator('#insightsCard tr', { hasText: 'P/VP Médio' });
    await expect(row.locator('td')).toHaveText(['P/VP Médio', 'N/D', '1.25x', '']);
    await expect(page.locator('#chartTitle')).toHaveText('Preço · variação normalizada');
    await page.locator('#metricSelect').selectOption('dy');
    await expect(page.locator('#chartTitle')).toHaveText('Dividend Yield');

    await page.locator('#exportRich').evaluate(button => button.click());
    const csv = await page.evaluate(() => window.exportedCsv);
    expect(csv).toContain('# P/VP Médio;N/D;1.25x;\n');
  });
});
