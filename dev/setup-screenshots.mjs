import assert from 'node:assert/strict';
import { readFileSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ui = new URL('../src/ui/', import.meta.url);
const screenshots = new URL('./screenshots/phase3/', import.meta.url);
const read = (name) => readFileSync(new URL(name + '.html', ui), 'utf8');
const html = read('Setup').replace(/<\?!= setupInclude_\('([A-Za-z]+)'\); \?>/g, (_, name) => read(name));
const modes = ['light', 'dark'];
const viewports = [{ width: 390, height: 844 }, { width: 1280, height: 800 }];

function mockAppsScript() {
  const mode = new URLSearchParams(location.search).get('mode');
  const data = {
    settings: { owner_names: 'Example Owner', timezone: 'Asia/Jakarta', default_currency: 'IDR',
      poll_minutes: 10, backfill_days: 0, gemini_enabled: false },
    banks: [
      { id: 'mandiri', label: 'Mandiri', enabled: true, mail_location: 'label', label_name: 'Bank alerts' },
      { id: 'jenius', label: 'Jenius', enabled: true, mail_location: 'any', label_name: '' },
    ],
    currencies: [{ id: 'IDR', label: 'Indonesian rupiah' }, { id: 'USD', label: 'US dollar' }],
    hasGeminiKey: true, geminiKeySuffix: 'TEST', installed: true, timerInstalled: true,
  };
  const response = (action, params) => {
    if (action === 'setupState') {
      return mode === 'error' ? { ok: false, error: 'Could not reach Apps Script. Try again.' } : { ok: true, data };
    }
    if (action === 'testGeminiKey') {
      return params.key === 'invalid' ? { ok: false, error: 'Gemini rejected this API key.' } : { ok: true, data: {
        models: [{ id: 'gemini-example-flash-lite', label: 'Gemini Flash-Lite' }],
      } };
    }
    if (action === 'previewSetup') {
      if (params.form.gemini_enabled && !params.form.gemini_model) {
        return { ok: false, error: 'Test the Gemini key and select an available model.' };
      }
      return { ok: true, data: { days: 7, token: 'example-preview',
        summary: { counts: mode === 'empty' ? {} : { expense: 2, review: 1, ignore: 1 }, pending: 0 } } };
    }
    return { ok: params.token === 'example-preview', data: { installed: true }, error: 'Try previewing again.' };
  };
  let succeed;
  window.google = { script: {
    run: {
      withSuccessHandler(callback) { succeed = callback; return this; },
      withFailureHandler() { return this; },
      api(action, params) {
        if (mode === 'loading') return;
        const callback = succeed;
        setTimeout(() => callback(response(action, params)), 20);
      },
    },
    host: { close() {} },
  } };
}

async function captureSetup(browser, url, { viewport, colorScheme }) {
  const context = await browser.newContext({ viewport, colorScheme });
  try {
    const page = await context.newPage();
    await page.addInitScript(mockAppsScript);
    const capture = (state) => page.screenshot({ animations: 'disabled',
      path: fileURLToPath(new URL(viewport.width + '-' + colorScheme + '-' + state + '.png', screenshots)) });
    const visit = async (mode, ready) => {
      await page.goto(url + '?mode=' + mode);
      await page.locator(ready).first().waitFor({ state: 'visible' });
    };
    const tap = async (selector) => {
      const button = page.locator(selector);
      await button.scrollIntoViewIfNeeded();
      assert.ok((await button.boundingBox()).height >= 44, selector + ' tap area');
      await button.click();
    };

    await visit('loading', '#loading ion-skeleton-text');
    await capture('loading');
    await visit('default', '#configure');
    await capture('configure');
    await tap('#gemini-enabled');
    await page.locator('#gemini-controls').waitFor({ state: 'visible' });
    await page.locator('#gemini-key input').fill('invalid');
    await tap('#gemini-test');
    await page.getByText('Gemini rejected this API key.').waitFor();
    await page.locator('#gemini-status').scrollIntoViewIfNeeded();
    await capture('gemini-error');
    await page.locator('#gemini-key input').fill('');
    await tap('#gemini-test');
    await page.getByText('Key verified. Choose a model.').waitFor();
    const model = page.locator('#gemini-model');
    assert.equal(await model.evaluate((element) => element.value), 'gemini-example-flash-lite');
    await model.scrollIntoViewIfNeeded();
    await capture('gemini-ready');
    const overflow = await page.locator('ion-content').evaluate((element) => {
      const scroll = element.shadowRoot.querySelector('.inner-scroll');
      return scroll.scrollWidth > scroll.clientWidth;
    });
    assert.equal(overflow, false);
    await tap('#preview-button');
    await page.getByText('Needs review').waitFor();
    await capture('preview');
    await tap('#install');
    await page.getByText('Setup complete').waitFor();
    await capture('done');

    await visit('empty', '#configure');
    await tap('#preview-button');
    await page.getByText('No bank alerts matched this preview.').waitFor();
    await capture('empty');
    await visit('error', '#retry');
    await capture('error');
    console.log(viewport.width + ' px ' + colorScheme + ' Setup checks passed.');
  } finally {
    await context.close();
  }
}

mkdirSync(screenshots, { recursive: true });
const server = createServer((_request, response) => {
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.end(html);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch(process.argv.includes('--chrome') ? { channel: 'chrome' } : {});
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  for (const viewport of viewports) {
    for (const colorScheme of modes) await captureSetup(browser, url, { viewport, colorScheme });
  }
} finally {
  await browser?.close();
  server.close();
}
