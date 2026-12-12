const assert = require('assert');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const mongoose = require('mongoose');
const testEnv = require('./helpers/testEnv');
require('../src/models/ReceiptPrinter');
const printer = require('../src/services/receiptPrinterSocket');
const { adminRouter, deviceRouter } = require('../src/controllers/ReceiptPrinterController');
const { TeamController } = require('../src/controllers/TeamController');
const Module = require('module');

const Job = mongoose.model('ReceiptPrinterJob');
const Status = mongoose.model('ReceiptPrinterStatus');
const key = 'a'.repeat(48);

async function connect(base, deviceKey = key) {
    const handshake = await fetch(base + '/socket.io/?EIO=4&transport=polling');
    const body = await handshake.text();
    assert.strictEqual(body[0], '0');
    const sid = JSON.parse(body.slice(1)).sid;
    const ws = new WebSocket(base.replace('http:', 'ws:') + '/socket.io/?EIO=4&transport=websocket&sid=' + sid);
    const events = [];
    const waiters = [];
    ws.onopen = () => {
        ws.send('2probe');
        ws.send('5');
        ws.send('40/receipt-printer,' + JSON.stringify({ key: deviceKey }));
    };
    ws.onmessage = ({ data }) => {
        const packet = String(data);
        if (packet === '2') ws.send('3');
        else {
            events.push(packet);
            for (const waiter of waiters.splice(0)) waiter();
        }
    };
    async function waitFor(prefix) {
        const deadline = Date.now() + 4000;
        while (Date.now() < deadline) {
            const index = events.findIndex(event => event.startsWith(prefix));
            if (index >= 0) return events.splice(index, 1)[0];
            await Promise.race([
                new Promise(resolve => waiters.push(resolve)),
                new Promise(resolve => setTimeout(resolve, 50))
            ]);
        }
        throw new Error('Socket event not received: ' + prefix + ' (received ' + events.join(', ') + ')');
    }
    return {
        ws,
        waitFor,
        event(name, value) { ws.send('42/receipt-printer,' + JSON.stringify([name, value])); },
        async next(name) {
            const prefix = '42/receipt-printer,';
            const deadline = Date.now() + 4000;
            while (Date.now() < deadline) {
                const packet = await waitFor(prefix);
                const [event, data] = JSON.parse(packet.slice(prefix.length));
                if (event === name) return data;
            }
            throw new Error('Missing event ' + name);
        },
        close() { ws.close(); }
    };
}

describe('receipt printer Socket.IO', function () {
    let server, io, base;

    before(async function () {
        await testEnv.connect();
        await Promise.all([Job.deleteMany({}), Status.deleteMany({})]);
        const app = express();
        const dbPath = require.resolve('../src/models/db');
        const settingsPath = require.resolve('../src/controllers/MainSettingController');
        const savedDb = require.cache[dbPath];
        const savedSettings = require.cache[settingsPath];
        const mockDb = new Module(dbPath);
        mockDb.exports = {};
        mockDb.loaded = true;
        let settingsRouter;
        try {
            require.cache[dbPath] = mockDb;
            delete require.cache[settingsPath];
            settingsRouter = require(settingsPath).router;
        } finally {
            if (savedDb) require.cache[dbPath] = savedDb;
            else delete require.cache[dbPath];
            if (savedSettings) require.cache[settingsPath] = savedSettings;
            else delete require.cache[settingsPath];
        }
        app.use(express.json());
        app.use('/mainSettings', settingsRouter);
        app.use('/receipt-printer/device', deviceRouter);
        app.use('/receipt-printer', adminRouter);
        app.use('/team', TeamController);
        server = http.createServer(app);
        io = new Server(server);
        await printer.initializeReceiptPrinterSocket(io);
        await new Promise(resolve => server.listen(0, resolve));
        base = `http://127.0.0.1:${server.address().port}`;
    });

    beforeEach(async function () {
        await Promise.all([Job.deleteMany({}), Status.deleteMany({}), testEnv.Team.deleteMany({}), testEnv.MainSettings.deleteMany({})]);
        await Status.create({ _id: 'receipt-printer', deviceKeyHash: printer.hashKey(key) });
    });

    after(async function () {
        await new Promise(resolve => io.close(resolve));
        await testEnv.disconnect();
    });

    it('rejects invalid keys', async function () {
        const device = await connect(base, 'b'.repeat(48));
        await device.waitFor('44/receipt-printer,');
        device.close();
    });

    it('pushes queued jobs only when ready and records a result', async function () {
        const device = await connect(base);
        await device.next('printer-connected');
        const response = await fetch(base + '/receipt-printer/jobs', {
            method: 'POST',
            headers: { Cookie: testEnv.adminCookie(), 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: 'text', text: 'Test' })
        });
        assert.strictEqual(response.status, 201);
        const job = await Job.findById((await response.json()).id);
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.strictEqual((await Job.findById(job.id)).status, 'queued');
        device.event('printer-ready', { ready: true });
        const received = await device.next('printer-job');
        assert.strictEqual(received.id, job.id);
        device.event('printer-result', { id: job.id, success: true, message: 'ok' });
        assert.strictEqual((await device.next('printer-result-ack')).id, job.id);
        device.event('printer-result', { id: job.id, success: true, message: 'ok' });
        assert.strictEqual((await device.next('printer-result-ack')).id, job.id);
        assert.strictEqual((await Job.findById(job.id)).status, 'completed');
        device.close();
        await testEnv.waitFor(() => !printer.printerConnection().online);
    });

    it('disconnects an authenticated printer when the key is regenerated', async function () {
        const device = await connect(base);
        await device.next('printer-connected');
        const response = await fetch(base + '/receipt-printer/device-key', {
            method: 'POST', headers: { Cookie: testEnv.adminCookie() }
        });
        assert.strictEqual(response.status, 200);
        await testEnv.waitFor(() => !printer.printerConnection().online);
        assert.strictEqual(printer.printerConnection().online, false);
        const oldDevice = await connect(base);
        await oldDevice.waitFor('44/receipt-printer,');
        oldDevice.close();
        device.close();
    });

    it('sends a complete structured receipt to the printer over Socket.IO', async function () {
        const device = await connect(base);
        await device.next('printer-connected');
        device.event('printer-ready', { ready: true });
        const response = await fetch(base + '/receipt-printer/jobs', {
            method: 'POST',
            headers: { Cookie: testEnv.adminCookie(), 'Content-Type': 'application/json' },
            body: JSON.stringify({
                type: 'receipt',
                markup: '<receipt><text size="2">Überschrift</text><logo id="##" scale="1x1"/><qr>https://example.com?a=1&amp;b=2</qr><barcode>12345</barcode></receipt>'
            })
        });
        assert.strictEqual(response.status, 201);
        const submitted = await response.json();
        const job = await device.next('printer-job');
        assert.strictEqual(job.id, submitted.id);
        assert.strictEqual(job.type, 'receipt');
        assert.strictEqual(job.payload.version, 2);
        assert.strictEqual(job.payload.blocks[0].text, 'Überschrift');
        assert.strictEqual(job.payload.blocks[1].id, '##');
        assert.strictEqual(job.payload.blocks[2].data, 'https://example.com?a=1&b=2');
        assert.strictEqual(job.payload.blocks[3].data, '12345');
        device.event('printer-result', { id: job.id, success: true, message: 'ok' });
        await device.next('printer-result-ack');
        device.close();
        await testEnv.waitFor(() => !printer.printerConnection().online);
    });

    it('replaces a stale connection on reconnect without redelivering its job', async function () {
        const first = await connect(base);
        await first.next('printer-connected');
        const job = await Job.create({ type: 'text', payload: { lines: [] } });
        first.event('printer-ready', { ready: true });
        assert.strictEqual((await first.next('printer-job')).id, job.id);
        const second = await connect(base);
        await second.next('printer-connected');
        second.event('printer-ready', { ready: true });
        await testEnv.waitFor(async () => (await Job.findById(job.id)).status === 'uncertain');
        assert.strictEqual((await Job.findById(job.id)).status, 'uncertain');
        second.close();
        await testEnv.waitFor(() => !printer.printerConnection().online);
    });

    it('marks an interrupted job uncertain without reprinting and accepts a later result', async function () {
        let device = await connect(base);
        await device.next('printer-connected');
        const job = await Job.create({ type: 'text', payload: { lines: [] } });
        device.event('printer-ready', { ready: true });
        assert.strictEqual((await device.next('printer-job')).id, job.id);
        device.close();
        await testEnv.waitFor(async () => (await Job.findById(job.id)).status === 'uncertain');
        assert.strictEqual((await Job.findById(job.id)).status, 'uncertain');

        device = await connect(base);
        await device.next('printer-connected');
        device.event('printer-ready', { ready: false });
        device.event('printer-result', { id: job.id, success: true, message: 'ok' });
        assert.strictEqual((await device.next('printer-result-ack')).id, job.id);
        assert.strictEqual((await Job.findById(job.id)).status, 'completed');
        device.close();
        await testEnv.waitFor(() => !printer.printerConnection().online);
    });

    it('marks unfinished jobs uncertain on server startup', async function () {
        const job = await Job.create({ type: 'text', payload: { lines: [] }, status: 'printing' });
        const sensitive = await Job.create({ type: 'receipt', payload: { secret: 'ABC123' }, status: 'printing', sensitive: true });
        const newServer = http.createServer();
        const newIo = new Server(newServer);
        await printer.initializeReceiptPrinterSocket(newIo);
        assert.strictEqual((await Job.findById(job.id)).status, 'uncertain');
        const recovered = await Job.findById(sensitive.id).lean();
        assert.strictEqual(recovered.status, 'uncertain');
        assert.deepStrictEqual(recovered.payload, { redacted: true });
        await new Promise(resolve => newIo.close(resolve));
    });

    it('restricts team printing to admins while the printer is connected', async function () {
        const team = await testEnv.Team.create({ name: 'Team A' });
        const request = cookie => fetch(base + '/team/print-receipts', {
            method: 'POST',
            headers: { ...(cookie ? { Cookie: cookie } : {}), 'Content-Type': 'application/json' },
            body: JSON.stringify({ teamId: team.id, kind: 'name' }),
            redirect: 'manual'
        });
        assert.strictEqual((await request()).status, 401);
        assert.strictEqual((await request(testEnv.adminCookie('user'))).status, 403);
        assert.strictEqual((await request(testEnv.adminCookie())).status, 409);
        assert.strictEqual(await Job.countDocuments(), 0);
        assert.strictEqual((await fetch(base + '/receipt-printer/connection', { redirect: 'manual' })).status, 401);
    });

    it('creates a separate validated name receipt for each team', async function () {
        await testEnv.Team.insertMany([{ name: 'A & <B>', group: 'A' }, { name: 'Zweite', group: 'B' }]);
        const device = await connect(base);
        await device.next('printer-connected');
        const request = body => fetch(base + '/team/print-receipts', {
            method: 'POST',
            headers: { Cookie: testEnv.adminCookie(), 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        const connection = await (await fetch(base + '/receipt-printer/connection', {
            headers: { Cookie: testEnv.adminCookie() }
        })).json();
        assert.deepStrictEqual(connection, { online: true, ready: false });
        const response = await request({ teamId: 'all', kind: 'name' });
        assert.strictEqual(response.status, 201);
        assert.strictEqual((await response.json()).count, 2);
        const jobs = await Job.find().lean();
        assert.strictEqual(jobs.length, 2);
        const first = jobs.find(job => job.payload.blocks.some(block => block.text === 'A & <B>'));
        assert.ok(first);
        assert.strictEqual(first.payload.cutmode, 'partial');
        assert.strictEqual(first.payload.blocks[0].id, '&&');
        assert.deepStrictEqual(first.payload.blocks[1], { type: 'feed', lines: 1 });
        assert.strictEqual(first.payload.blocks[2].size, 2);
        assert.deepStrictEqual(first.payload.blocks[3], { type: 'feed', lines: 5 });

        device.event('printer-ready', { ready: true });
        const receivedNames = [];
        for (let i = 0; i < 2; i++) {
            const delivered = await device.next('printer-job');
            receivedNames.push(delivered.payload.blocks[2].text);
            device.event('printer-result', { id: delivered.id, success: true, message: 'ok' });
            await device.next('printer-result-ack');
        }
        assert.deepStrictEqual(receivedNames.sort(), ['A & <B>', 'Zweite']);

        const selected = await testEnv.Team.findOne({ name: 'Zweite' });
        assert.strictEqual((await request({ teamId: selected.id, kind: 'name' })).status, 201);
        const single = await device.next('printer-job');
        assert.strictEqual(single.payload.blocks[2].text, 'Zweite');
        device.event('printer-result', { id: single.id, success: true, message: 'ok' });
        await device.next('printer-result-ack');

        assert.strictEqual((await request({ teamId: 'all', kind: 'accessCode' })).status, 400);
        assert.strictEqual((await request({ teamId: 'bad-id', kind: 'name' })).status, 400);
        assert.strictEqual((await request({ teamId: 'a'.repeat(24), kind: 'name' })).status, 404);
        await Job.deleteMany({});
        await testEnv.Team.create({ name: 'Ungültig 🏆', group: 'C' });
        const invalid = await request({ teamId: 'all', kind: 'name' });
        assert.strictEqual(invalid.status, 400);
        assert.match((await invalid.json()).error, /nicht unterstützte Zeichen/);
        assert.strictEqual(await Job.countDocuments(), 0);
        device.close();
        await testEnv.waitFor(() => !printer.printerConnection().online);
    });

    it('prints one access code without exposing it in the overview and removes it after confirmation', async function () {
        const team = await testEnv.Team.create({ name: 'Team & Co', accessCode: 'ABC123' });
        const missing = await testEnv.Team.create({ name: 'Ohne Code', accessCodeHash: 'unrecoverable' });
        const device = await connect(base);
        await device.next('printer-connected');
        const request = (teamId, origin = 'https://tournament-planner.tailbf3b50.ts.net') => fetch(base + '/team/print-receipts', {
            method: 'POST',
            headers: { Cookie: testEnv.adminCookie(), 'Content-Type': 'application/json' },
            body: JSON.stringify({ teamId, kind: 'accessCode', origin })
        });
        assert.strictEqual((await request(missing.id)).status, 400);
        assert.strictEqual(await Job.countDocuments(), 0);
        for (const invalid of ['', 'javascript:alert(1)', 'https://example.com/path', 'https://user:pass@example.com']) {
            assert.strictEqual((await request(team.id, invalid)).status, 400);
        }
        assert.strictEqual(await Job.countDocuments(), 0);
        assert.strictEqual((await request(team.id)).status, 201);
        const overview = await (await fetch(base + '/receipt-printer/status', {
            headers: { Cookie: testEnv.adminCookie() }
        })).text();
        assert.ok(!overview.includes('ABC123'));
        assert.ok(overview.includes('[Team-Zugangscode]'));

        device.event('printer-ready', { ready: true });
        const job = await device.next('printer-job');
        assert.strictEqual(job.payload.blocks[0].id, '&&');
        assert.ok(job.payload.blocks.some(block => block.text === 'Budeturnier 2027'));
        assert.strictEqual(job.payload.version, 2);
        const teamIndex = job.payload.blocks.findIndex(block => block.text === 'Team & Co');
        assert.ok(teamIndex >= 0);
        assert.strictEqual(job.payload.blocks[teamIndex + 2].text, 'MyTeam Seite:');
        assert.deepStrictEqual(job.payload.blocks[teamIndex + 3], {
            type: 'qr', data: 'https://tournament-planner.tailbf3b50.ts.net/myteam/login',
            align: 'center', size: 6, ec: 'M'
        });
        assert.strictEqual(job.payload.blocks[teamIndex + 4].text, 'Zugangscode:');
        assert.strictEqual(job.payload.blocks[teamIndex + 5].text, 'ABC123');
        assert.strictEqual(job.payload.blocks[teamIndex + 6].id, '##');
        device.event('printer-result', { id: job.id, success: true, message: 'ok' });
        await device.next('printer-result-ack');
        const stored = await Job.findById(job.id).lean();
        assert.strictEqual(stored.status, 'completed');
        assert.deepStrictEqual(stored.payload, { redacted: true });
        device.close();
        await testEnv.waitFor(() => !printer.printerConnection().online);
    });

    it('removes a sensitive payload when a delivery becomes uncertain', async function () {
        const device = await connect(base);
        await device.next('printer-connected');
        const job = await Job.create({ type: 'receipt', payload: { secret: 'ABC123' }, sensitive: true });
        device.event('printer-ready', { ready: true });
        await device.next('printer-job');
        device.close();
        await testEnv.waitFor(async () => {
            const stored = await Job.findById(job.id).lean();
            return stored.status === 'uncertain' && stored.payload.redacted;
        });
        const stored = await Job.findById(job.id).lean();
        assert.strictEqual(stored.status, 'uncertain');
        assert.deepStrictEqual(stored.payload, { redacted: true });
    });

    it('saves the switch, disconnects the printer, blocks reconnects and preserves pending jobs', async function () {
        await testEnv.seedSettings();
        const device = await connect(base);
        await device.next('printer-connected');
        const printing = await Job.create({ type: 'text', payload: { lines: [] } });
        device.event('printer-ready', { ready: true });
        await device.next('printer-job');
        const queued = await Job.create({ type: 'text', payload: { lines: [] } });
        const toggle = (enabled, cookie = testEnv.adminCookie()) => fetch(base + '/mainSettings/receipt-printer', {
            method: 'POST', redirect: 'manual',
            headers: { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
            body: enabled ? 'enabled=false&enabledCheckbox=true' : 'enabled=false'
        });
        assert.strictEqual((await toggle(false, testEnv.adminCookie('user'))).status, 403);
        assert.strictEqual((await testEnv.MainSettings.findOne()).receiptPrinterEnabled, true);
        assert.strictEqual((await toggle(false)).status, 302);
        assert.strictEqual((await testEnv.MainSettings.findOne()).receiptPrinterEnabled, false);
        await testEnv.waitFor(async () => (await Job.findById(printing.id)).status === 'uncertain');
        assert.strictEqual((await Job.findById(printing.id)).status, 'uncertain');
        assert.strictEqual((await Job.findById(queued.id)).status, 'queued');
        assert.strictEqual(printer.printerConnection().online, false);

        const headers = { Cookie: testEnv.adminCookie(), 'Content-Type': 'application/json' };
        assert.deepStrictEqual(await (await fetch(base + '/receipt-printer/connection', { headers })).json(),
            { enabled: false, online: false, ready: false });
        assert.strictEqual((await fetch(base + '/receipt-printer', { headers })).status, 403);
        assert.strictEqual((await fetch(base + '/receipt-printer/jobs', { method: 'POST', headers, body: JSON.stringify({ type: 'text', text: 'X' }) })).status, 403);
        assert.strictEqual((await fetch(base + '/receipt-printer/device/jobs/next?ready=true', {
            headers: { Authorization: `Bearer ${key}` }
        })).status, 403);
        const team = await testEnv.Team.create({ name: 'Team A' });
        assert.strictEqual((await fetch(base + '/team/print-receipts', {
            method: 'POST', headers, body: JSON.stringify({ teamId: team.id, kind: 'name' })
        })).status, 403);
        const rejected = await connect(base);
        await rejected.waitFor('44/receipt-printer,');
        await testEnv.waitFor(() => rejected.ws.readyState === WebSocket.CLOSED);
        assert.strictEqual(rejected.ws.readyState, WebSocket.CLOSED);

        assert.strictEqual((await toggle(true)).status, 302);
        assert.strictEqual((await testEnv.MainSettings.findOne()).receiptPrinterEnabled, true);
        const reconnected = await connect(base);
        await reconnected.next('printer-connected');
        reconnected.event('printer-ready', { ready: true });
        assert.strictEqual((await reconnected.next('printer-job')).id, queued.id);
        reconnected.event('printer-result', { id: queued.id, success: true, message: 'ok' });
        await reconnected.next('printer-result-ack');
        reconnected.close();
        await testEnv.waitFor(() => !printer.printerConnection().online);
    });
});
