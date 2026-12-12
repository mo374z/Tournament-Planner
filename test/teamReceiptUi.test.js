const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Handlebars = require('handlebars');

describe('team receipt controls', function () {
    it('enables only valid choices while connected and submits the selected team', async function () {
        const template = fs.readFileSync(path.join(__dirname, '..', 'src', 'views', 'layouts', 'teamlist.hbs'), 'utf8');
        const script = template.match(/<script>\s*(\(\(\) => \{[\s\S]*?\n\}\)\(\);)/);
        assert.ok(script, 'team receipt script missing');
        for (const id of ['teamPrinterSelection', 'printTeamName', 'printTeamCode']) {
            assert.match(template, new RegExp(`<[^>]+id="${id}"[^>]+disabled`));
        }

        const elements = {};
        for (const id of ['teamPrinterArea', 'teamPrinterSelection', 'printTeamName', 'printTeamCode', 'teamPrinterStatus', 'teamPrinterMessage']) {
            elements[id] = {
                disabled: true, value: '', textContent: '', handlers: {},
                addEventListener(event, handler) { this.handlers[event] = handler; }
            };
        }
        let connection = { online: false, ready: false };
        let interval;
        let submitted;
        const fetch = async (url, options) => {
            if (url === '/receipt-printer/connection') {
                if (!connection) throw new Error('offline');
                return { ok: true, json: async () => connection };
            }
            submitted = JSON.parse(options.body);
            return { ok: true, json: async () => ({ count: 1 }) };
        };
        vm.runInNewContext(script[1], {
            document: { getElementById: id => elements[id] },
            window: { location: { origin: 'https://tournament-planner.tailbf3b50.ts.net' } },
            fetch, AbortController, setTimeout, clearTimeout,
            setInterval: handler => { interval = handler; }
        });
        await new Promise(resolve => setImmediate(resolve));
        const selection = elements.teamPrinterSelection;
        const name = elements.printTeamName;
        const code = elements.printTeamCode;
        assert.ok(selection.disabled && name.disabled && code.disabled);

        connection = { online: true, ready: false };
        await interval();
        assert.strictEqual(elements.teamPrinterArea.hidden, false);
        assert.strictEqual(selection.disabled, false);
        assert.ok(name.disabled && code.disabled);
        selection.value = 'all';
        selection.handlers.change();
        assert.strictEqual(name.disabled, false);
        assert.strictEqual(code.disabled, true);
        selection.value = 'team-id';
        selection.handlers.change();
        assert.strictEqual(code.disabled, false);
        await code.handlers.click();
        assert.deepStrictEqual(submitted, {
            teamId: 'team-id',
            kind: 'accessCode',
            origin: 'https://tournament-planner.tailbf3b50.ts.net'
        });

        connection = { enabled: false, online: false, ready: false };
        await new Promise(resolve => setImmediate(resolve));
        await interval();
        assert.strictEqual(elements.teamPrinterArea.hidden, true);
        assert.ok(selection.disabled && name.disabled && code.disabled);

        connection = { online: false, ready: false };
        await new Promise(resolve => setImmediate(resolve));
        await interval();
        assert.strictEqual(elements.teamPrinterArea.hidden, false);
        assert.ok(selection.disabled && name.disabled && code.disabled);
        connection = null;
        await interval();
        assert.match(elements.teamPrinterStatus.textContent, /nicht geprüft/);
        assert.ok(selection.disabled && name.disabled && code.disabled);
    });

    it('hides the team print area in the initially rendered page when disabled', function () {
        const template = Handlebars.compile(fs.readFileSync(path.join(__dirname, '..', 'src', 'views', 'layouts', 'teamlist.hbs'), 'utf8'));
        const disabled = template({ receiptPrinterEnabled: false, list: [] });
        const enabled = template({ receiptPrinterEnabled: true, list: [] });
        assert.match(disabled, /id="teamPrinterArea"[^>]*hidden/);
        assert.doesNotMatch(enabled, /id="teamPrinterArea"[^>]*hidden/);
    });

    it('only links to printer management while the setting is enabled', function () {
        const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'views', 'layouts', 'editMainSettings.hbs'), 'utf8');
        const fragment = source.slice(source.indexOf('<div class="tab-pane fade" id="cashier-printer-tab-pane"'), source.indexOf('<div class="tab-pane fade" id="templates-tab-pane"'));
        const template = Handlebars.compile(fragment);
        const enabled = template({ mainSettings: { receiptPrinterEnabled: true } });
        const disabled = template({ mainSettings: { receiptPrinterEnabled: false } });
        assert.match(enabled, /id="receipt-printer-enabled"[^>]*checked/);
        assert.match(enabled, /href="\/receipt-printer"/);
        assert.doesNotMatch(disabled, /id="receipt-printer-enabled"[^>]*checked/);
        assert.doesNotMatch(disabled, /href="\/receipt-printer"/);
        assert.match(disabled, /aria-disabled="true">Bondrucker verwalten/);
    });
});
