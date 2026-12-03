const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

require('../src/models/Team');

describe('Certificate artwork', function () {
  it('uses the requested gold shades in order on both sides', function () {
    const template = fs.readFileSync(path.join(__dirname, '..', 'public', 'templates', 'certificate_template.html'), 'utf8');
    for (const [name, hex] of [['gold-dark', '966c1a'], ['gold-medium', 'ddbb4e'], ['gold-light', 'f3df92']]) {
      assert.match(template, new RegExp(`\\.${name}\\s*\\{\\s*background:\\s*#${hex};`));
    }
    for (const [stat, color] of [[1, 'gold-dark'], [2, 'gold-medium'], [3, 'gold-light'], [4, 'gold-dark'], [5, 'gold-medium'], [6, 'gold-light']]) {
      assert.match(template, new RegExp(`<div class="sstripe ${color}"[^>]*>{{STAT_${stat}}}</div>`));
    }
  });

  it('embeds the anniversary logo and SVG skyline when generating a PDF', async function () {
    let html;
    let pdfOptions;
    let closed = false;
    const mockPuppeteer = new Module(require.resolve('puppeteer'));
    mockPuppeteer.loaded = true;
    mockPuppeteer.exports = { launch: async () => ({
      newPage: async () => ({
        setContent: async content => { html = content; },
        pdf: async options => { pdfOptions = options; }
      }),
      close: async () => { closed = true; }
    }) };
    const puppeteerPath = require.resolve('puppeteer');
    const controllerPath = require.resolve('../src/controllers/CertificateController');
    const cachedPuppeteer = require.cache[puppeteerPath];
    const cachedController = require.cache[controllerPath];

    try {
      require.cache[puppeteerPath] = mockPuppeteer;
      delete require.cache[controllerPath];
      const { generateCertificatePdf } = require(controllerPath);
      await generateCertificatePdf({ name: 'Testteam', finalPlacement: 1 }, 'test-certificate.pdf');
    } finally {
      if (cachedPuppeteer) require.cache[puppeteerPath] = cachedPuppeteer;
      else delete require.cache[puppeteerPath];
      if (cachedController) require.cache[controllerPath] = cachedController;
      else delete require.cache[controllerPath];
    }

    const logo = html.match(/<img class="jubilee-logo" src="data:image\/png;base64,([^"]+)"/);
    const skyline = html.match(/<img class="skyline" src="data:image\/svg\+xml;base64,([^"]+)"/);
    assert.ok(logo, 'anniversary logo must be embedded');
    assert.ok(skyline, 'SVG skyline must be embedded');
    assert.deepStrictEqual(Buffer.from(logo[1], 'base64'), fs.readFileSync(path.join(__dirname, '..', 'public', 'templates', 'logo_40Jahre_dunkel.png')));
    assert.deepStrictEqual(Buffer.from(skyline[1], 'base64'), fs.readFileSync(path.join(__dirname, '..', 'public', 'templates', 'skyline.svg')));
    assert.doesNotMatch(html, /jubilee-seal|40 Jahre Jubiläum|skyline\.png/);
    assert.match(html, /Testteam/);
    assert.match(html, /1\. Platz/);
    assert.strictEqual(pdfOptions.format, 'A4');
    assert.strictEqual(closed, true);
  });
});
