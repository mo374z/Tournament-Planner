const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const express = require('express');
const Handlebars = require('handlebars');
const puppeteer = require('puppeteer');
const env = require('./helpers/testEnv');
const { soundNames } = require('../src/services/soundFiles');

describe('Kitchen order sound', function () {
  this.timeout(15000);
  let server;
  let base;
  let tempDir;
  let settings;
  let originalFindOne;
  let browserHtml;

  before(async function () {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitchen-sound-test-'));
    const soundPath = require.resolve('../src/services/soundFiles');
    const dbPath = require.resolve('../src/models/db');
    const settingsPath = require.resolve('../src/controllers/MainSettingController');
    const cashierPath = require.resolve('../src/controllers/CashierController');
    const saved = new Map([soundPath, dbPath, settingsPath, cashierPath].map(file => [file, require.cache[file]]));
    const mockSound = new Module(soundPath);
    mockSound.exports = { soundsDir: tempDir, soundNames };
    mockSound.loaded = true;
    const mockDb = new Module(dbPath);
    mockDb.exports = {};
    mockDb.loaded = true;
    let mainRouter;
    let cashierRouter;
    try {
      require.cache[soundPath] = mockSound;
      require.cache[dbPath] = mockDb;
      delete require.cache[settingsPath];
      delete require.cache[cashierPath];
      mainRouter = require(settingsPath).router;
      cashierRouter = require(cashierPath).router;
    } finally {
      for (const [file, cached] of saved) {
        if (cached) require.cache[file] = cached;
        else delete require.cache[file];
      }
    }

    settings = new env.MainSettings();
    settings.save = async () => settings;
    originalFindOne = env.MainSettings.findOne;
    env.MainSettings.findOne = () => ({
      lean: async () => settings.toObject(),
      then: (resolve, reject) => Promise.resolve(settings).then(resolve, reject)
    });
    const app = express();
    app.get('/test-kitchen', (req, res) => res.send(browserHtml));
    app.get('/sounds/kitchenordersound.mp3', (req, res) => {
      res.type('audio/mpeg').send(fs.readFileSync(path.join(env.ROOT, 'src', 'static', 'sounds', 'Horn.mp3')));
    });
    app.use('/mainSettings', mainRouter);
    app.use('/cashier', cashierRouter);
    server = await new Promise(resolve => {
      const instance = app.listen(0, () => resolve(instance));
    });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async function () {
    if (server) await new Promise(resolve => server.close(resolve));
    if (originalFindOne) env.MainSettings.findOne = originalFindOne;
    if (tempDir) {
      const file = path.join(tempDir, `${soundNames.kitchenOrder}.mp3`);
      if (fs.existsSync(file)) fs.unlinkSync(file);
      fs.rmdirSync(tempDir);
    }
  });

  it('renders the separate optional sound controls in the settings', function () {
    const source = fs.readFileSync(path.join(env.ROOT, 'src', 'views', 'layouts', 'editMainSettings.hbs'), 'utf8');
    const template = Handlebars.compile(source.slice(source.indexOf('<!-- Sounds Tab -->'), source.indexOf('<!-- Statistics Tab -->')));
    const disabled = template({ mainSettings: { soundOptions: { kitchenOrder: false } } });
    const enabled = template({ mainSettings: { soundOptions: { kitchenOrder: true } } });
    assert.match(disabled, /Sounds für Kasse/);
    assert.match(disabled, /Kein Sound/);
    assert.match(disabled, /sounds\/upload\/kitchenOrder/);
    assert.match(disabled, /sounds\/download\/kitchenOrder/);
    assert.match(disabled, /sounds\/delete\/kitchenOrder/);
    assert.doesNotMatch(disabled, /data-type="kitchenOrder" checked/);
    assert.match(enabled, /data-type="kitchenOrder" checked/);
  });

  it('uploads, toggles, downloads and removes an optional sound', async function () {
    const headers = { Cookie: env.adminCookie() };
    const cashier = { Cookie: env.adminCookie('cashier') };
    const getSound = async () => (await fetch(base + '/cashier/kitchen/sound', { headers: cashier })).json();
    const toggle = enabled => fetch(base + '/mainSettings/sounds/toggle/kitchenOrder', {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled })
    });

    assert.strictEqual(settings.soundOptions.kitchenOrder, false);
    assert.deepStrictEqual(await getSound(), { soundUrl: null });
    assert.strictEqual((await toggle(true)).status, 200);
    assert.deepStrictEqual(await getSound(), { soundUrl: null });

    const invalid = new FormData();
    invalid.append('soundFile', new Blob(['not audio']), 'order.txt');
    const rejected = await fetch(base + '/mainSettings/sounds/upload/kitchenOrder', {
      method: 'POST', headers, body: invalid, redirect: 'manual'
    });
    assert.strictEqual(rejected.headers.get('location'), '/mainSettings?soundError=1#sounds');
    assert.deepStrictEqual(await getSound(), { soundUrl: null });

    const bytes = Buffer.from('ID3 test sound');
    const form = new FormData();
    form.append('soundFile', new Blob([bytes], { type: 'audio/mpeg' }), 'order.mp3');
    const upload = await fetch(base + '/mainSettings/sounds/upload/kitchenOrder', {
      method: 'POST', headers, body: form, redirect: 'manual'
    });
    assert.strictEqual(upload.status, 302);
    assert.strictEqual(upload.headers.get('location'), '/mainSettings?soundSaved=1#sounds');
    assert.deepStrictEqual(await getSound(), { soundUrl: '/sounds/kitchenordersound.mp3' });
    const status = await (await fetch(base + '/mainSettings/sounds/status', { headers })).json();
    assert.strictEqual(status.kitchenOrder, true);
    const download = await fetch(base + '/mainSettings/sounds/download/kitchenOrder', { headers });
    assert.strictEqual(download.status, 200);
    assert.deepStrictEqual(Buffer.from(await download.arrayBuffer()), bytes);
    assert.strictEqual((await toggle(false)).status, 200);
    assert.deepStrictEqual(await getSound(), { soundUrl: null });
    assert.strictEqual((await fetch(base + '/cashier/kitchen/sound', { headers: { Cookie: env.adminCookie('TV') } })).status, 403);
    assert.strictEqual((await toggle(true)).status, 200);
    const removed = await fetch(base + '/mainSettings/sounds/delete/kitchenOrder', { method: 'POST', headers, redirect: 'manual' });
    assert.strictEqual(removed.status, 302);
    assert.deepStrictEqual(await getSound(), { soundUrl: null });
    assert.strictEqual((await fetch(base + '/mainSettings/sounds/download/kitchenOrder', { headers })).status, 404);
  });

  it('plays only new enabled orders and offers recovery when autoplay is blocked', async function () {
    const template = fs.readFileSync(path.join(env.ROOT, 'src', 'views', 'layouts', 'kitchenPage.hbs'), 'utf8');
    const html = Handlebars.compile(template)({ socketConfig: { protocol: 'http', host: 'localhost', socketPort: 1 } });
    const setup = `<style>.d-none { display: none !important; }</style><script>
      window.handlers = {};
      window.audioAttempts = [];
      window.soundUrl = null;
      window.soundRequests = 0;
      window.blockAudio = false;
      window.soundError = false;
      window.io = () => ({ on: (name, callback) => { window.handlers[name] = callback; } });
      window.fetch = async url => {
        if (url === '/cashier/kitchen/orders') return { ok: true, json: async () => ({ success: true, orders: [window.order('old')] }) };
        if (url === '/cashier/kitchen/sound') {
          window.soundRequests++;
          return { ok: !window.soundError, json: async () => ({ soundUrl: window.soundUrl }) };
        }
        throw new Error('Unexpected request: ' + url);
      };
      window.order = id => ({ id, teamName: 'Team', createdAt: '2026-01-01T10:00:00Z', items: [] });
      window.Audio = function(src) {
        this.play = async () => {
          window.audioAttempts.push(src);
          if (window.blockAudio) throw new DOMException('Autoplay blocked', 'NotAllowedError');
        };
      };
    </script>`;
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    try {
      const page = await browser.newPage();
      await page.setRequestInterception(true);
      page.on('request', request => request.abort());
      await page.setContent(setup + html);
      await page.waitForFunction(() => document.getElementById('openOrderCount').textContent === '1');
      assert.deepStrictEqual(await page.evaluate(() => window.audioAttempts), []);

      await page.evaluate(() => window.handlers.kitchenOrderCreated(window.order('muted')));
      await page.waitForFunction(() => window.soundRequests === 1);
      assert.deepStrictEqual(await page.evaluate(() => window.audioAttempts), []);

      await page.evaluate(() => {
        window.soundUrl = '/sounds/kitchenordersound.mp3';
        window.handlers.kitchenOrderCreated(window.order('new'));
      });
      await page.waitForFunction(() => window.audioAttempts.length === 1);
      await page.evaluate(() => window.handlers.kitchenOrderCreated(window.order('new')));
      assert.strictEqual(await page.evaluate(() => window.soundRequests), 2);

      await page.evaluate(() => {
        window.blockAudio = true;
        window.handlers.kitchenOrderCreated(window.order('blocked'));
      });
      await page.waitForFunction(() => !document.getElementById('retryKitchenSound').classList.contains('d-none'));
      await page.evaluate(() => { window.blockAudio = false; });
      await page.click('#retryKitchenSound');
      await page.waitForFunction(() => window.audioAttempts.length === 3 && document.getElementById('kitchenSoundWarning').classList.contains('d-none'));

      await page.evaluate(() => {
        window.soundError = true;
        window.handlers.kitchenOrderCreated(window.order('error'));
      });
      await page.waitForFunction(() => !document.getElementById('kitchenSoundWarning').classList.contains('d-none'));
      assert.match(await page.$eval('#kitchenSoundMessage', el => el.textContent), /konnte nicht abgespielt werden/);
      assert.strictEqual(await page.evaluate(() => window.audioAttempts.length), 3);

      await page.evaluate(() => { window.soundError = false; window.soundUrl = null; });
      await page.click('#enableKitchenSound');
      await page.waitForFunction(() => document.getElementById('kitchenSoundMessage').textContent.includes('kein Bestellton'));
      assert.strictEqual(await page.evaluate(() => window.audioAttempts.length), 3);
      await page.evaluate(() => { window.soundUrl = '/sounds/kitchenordersound.mp3'; });
      await page.click('#enableKitchenSound');
      await page.waitForFunction(() => window.audioAttempts.length === 4 && document.getElementById('kitchenSoundWarning').classList.contains('d-none'));
    } finally {
      await browser.close();
    }
  });

  it('unlocks real browser audio after an autoplay block', async function () {
    const template = fs.readFileSync(path.join(env.ROOT, 'src', 'views', 'layouts', 'kitchenPage.hbs'), 'utf8');
    const html = Handlebars.compile(template)({ socketConfig: { protocol: 'http', host: 'localhost', socketPort: 1 } });
    const setup = `<style>.d-none { display: none !important; }</style><script>
      window.handlers = {};
      window.io = () => ({ on: (name, callback) => { window.handlers[name] = callback; } });
      window.fetch = async url => url === '/cashier/kitchen/orders'
        ? { ok: true, json: async () => ({ success: true, orders: [] }) }
        : { ok: true, json: async () => ({ soundUrl: '/sounds/kitchenordersound.mp3' }) };
      const NativeAudio = window.Audio;
      window.Audio = function(src) { window.soundElement = new NativeAudio(src); return window.soundElement; };
      window.addEventListener('load', () => setTimeout(() => window.handlers.kitchenOrderCreated({
        id: 'real', teamName: 'Team', createdAt: '2026-01-01T10:00:00Z', items: []
      }), 20));
    </script>`;
    browserHtml = setup + html;
    const browser = await puppeteer.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--autoplay-policy=user-gesture-required']
    });
    try {
      const page = await browser.newPage();
      await page.setRequestInterception(true);
      page.on('request', request => {
        if (request.url().startsWith(base + '/')) request.continue();
        else request.abort();
      });
      await page.goto(base + '/test-kitchen');
      await new Promise(resolve => setTimeout(resolve, 500));
      assert.strictEqual(await page.$eval('#retryKitchenSound', button => button.classList.contains('d-none')), false);
      await page.click('#retryKitchenSound');
      await page.waitForFunction(() => document.getElementById('kitchenSoundWarning').classList.contains('d-none') &&
        window.soundElement && !window.soundElement.paused, { timeout: 5000 });
      await page.evaluate(() => {
        window.firstSound = window.soundElement;
        setTimeout(() => window.handlers.kitchenOrderCreated({
          id: 'next', teamName: 'Team', createdAt: '2026-01-01T10:01:00Z', items: []
        }), 20);
      });
      await page.waitForFunction(() => window.soundElement !== window.firstSound && !window.soundElement.paused, { timeout: 5000 });
    } finally {
      await browser.close();
    }
  });
});
