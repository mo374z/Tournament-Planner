const assert = require('assert');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const mongoose = require('mongoose');
const testEnv = require('./helpers/testEnv');
require('../src/models/ReceiptPrinter');
const printer = require('../src/services/receiptPrinterSocket');
const { adminRouter } = require('../src/controllers/ReceiptPrinterController');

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
        app.use(express.json());
        app.use('/receipt-printer', adminRouter);
        server = http.createServer(app);
        io = new Server(server);
        await printer.initializeReceiptPrinterSocket(io);
        await new Promise(resolve => server.listen(0, resolve));
        base = `http://127.0.0.1:${server.address().port}`;
    });

    beforeEach(async function () {
        await Promise.all([Job.deleteMany({}), Status.deleteMany({})]);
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
        const newServer = http.createServer();
        const newIo = new Server(newServer);
        await printer.initializeReceiptPrinterSocket(newIo);
        assert.strictEqual((await Job.findById(job.id)).status, 'uncertain');
        await new Promise(resolve => newIo.close(resolve));
    });
});
