const { test, expect } = require('@playwright/test');
const { readFileSync } = require('node:fs');
const path = require('node:path');

test('simulates matched dates, real cash events and recurring deposits', async ({ page }) => {
  const dates = ['2026-03-30', '2026-03-31', '2026-04-02', '2026-04-06', '2026-04-07'];
  const data = {
    meta: {
      version: 1, range: { from: dates[0], to: dates.at(-1) },
      accepted: { stock: 1, fund: 1 }, assets: { stock: 2, fund: 1 }, rejected: [], sourceFiles: 2
    },
    fields: { stock: ['price', 'dy'], fund: ['price'] },
    dates,
    economy: dates.map((_, index) => [index, 0, 5]),
    benchmarks: { '^BVSP': dates.map((_, index) => [index, 100]) },
    series: {
      stock: {
        PETR4: {
          d: [0, 1, 2, 3, 4], v: [[4, 8], [10, 8], [10, 8], [10, 20], [10, 20]],
          dividends: { from: dates[0], to: dates.at(-1), events: [[dates[2], 1]] }
        },
        VALE3: {
          d: [1, 3, 4], v: [[10, 1], [10, 4], [10, 4]],
          dividends: { from: dates[1], to: dates.at(-1), events: [] }
        }
      },
      fund: { HGLG11: { d: [0, 4], v: [[10], [10]] } }
    }
  };

  await page.route('https://simulator.test/**', route => {
    const file = new URL(route.request().url()).pathname.slice(1);
    if (file === 'history-data.js') {
      return route.fulfill({ contentType: 'application/javascript', body: 'window.B3_HISTORY_DATA = ' + JSON.stringify(data) });
    }
    return route.fulfill({ path: path.resolve(__dirname, '..', file) });
  });
  await page.route('https://api.rss2json.com/**', route => route.fulfill({ json: { status: 'ok', items: [] } }));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.goto('https://simulator.test/history-dashboard.html?compare=VALE3');
  await page.locator('#openSimulatorBtn').click();
  await page.selectOption('#simTaxMode', 'gross');
  await page.selectOption('#simDcaFreq', 'monthly');
  await page.locator('#simDcaCapital').fill('100');
  await page.locator('#simDcaCapital').dispatchEvent('change');
  await expect(page.locator('#simExecPeriodLabel')).toContainText('2026-03-31');
  await expect(page.locator('#simExecCapitalLabel')).toHaveText('R$ 1100.00');
  await expect(page.locator('#simExecFinalValLabel')).toHaveText('R$ 1150.00');

  const download = async id => {
    await page.locator('#simExportDropdown .dropdown-toggle').click();
    const pending = page.waitForEvent('download');
    await page.locator('#' + id).click();
    return readFileSync(await (await pending).path(), 'utf8');
  };

  const result = JSON.parse(await download('downloadSimJson'));
  expect(result.totalDividends).toBe(50);
  expect(result.twrPct).toBeCloseTo(5);
  expect(result.maxDrawdown).toBe(0);
  expect(result.finalCdiVal).toBe(1100);
  expect(result.correlationMatrix[0].row[1]).toBeNull();
  expect(result.portfolioTimeSeries.at(-1).ibovValue).toBe(1100);
  expect(result.portfolioTimeSeries.at(-1).ifixValue).toBeNull();
  expect(await download('downloadSimCsv')).toContain('Excesso vs Selic estimada');

  await page.locator('#simScaleNormBtn').click();
  await expect(page.locator('#simMainChart svg')).not.toContainText('%%');
  expect(errors).toEqual([]);
});
