const assert = require('assert');
const express = require('express');
const path = require('path');
const { engine } = require('express-handlebars');
const mongoose = require('mongoose');
const testEnv = require('./helpers/testEnv');
const { adminRouter, deviceRouter } = require('../src/controllers/ReceiptPrinterController');

describe('receipt printer controller', function () {
    let server;
    let base;
    const cookie = testEnv.adminCookie();
    const ReceiptPrinterJob = mongoose.model('ReceiptPrinterJob');
    const ReceiptPrinterStatus = mongoose.model('ReceiptPrinterStatus');

    before(async function () {
        await testEnv.connect();
        const app = express();
        app.set('views', path.join(__dirname, '..', 'src', 'views'));
        app.engine('hbs', engine({ extname: 'hbs', defaultLayout: false }));
        app.set('view engine', 'hbs');
        app.use(express.json());
        app.use(express.urlencoded({ extended: true }));
        app.use('/receipt-printer/device', deviceRouter);
        app.use('/receipt-printer', adminRouter);
        server = await new Promise(resolve => {
            const s = app.listen(0, () => resolve(s));
        });
        base = `http://127.0.0.1:${server.address().port}`;
    });

    beforeEach(async function () {
        await Promise.all([ReceiptPrinterJob.deleteMany({}), ReceiptPrinterStatus.deleteMany({})]);
    });

    after(async function () {
        await new Promise(resolve => server.close(resolve));
        await testEnv.disconnect();
    });

    const admin = (method, url, body) => fetch(base + url, {
        method,
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined
    });
    const device = (method, url, key, body) => fetch(base + '/receipt-printer/device' + url, {
        method,
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined
    });
    const createKey = async () => (await (await admin('POST', '/receipt-printer/device-key')).json()).key;

    it('requires an admin session', async function () {
        assert.strictEqual((await fetch(base + '/receipt-printer/status', { redirect: 'manual' })).status, 401);
        const user = await fetch(base + '/receipt-printer/status', { headers: { Cookie: testEnv.adminCookie('user') }, redirect: 'manual' });
        assert.strictEqual(user.status, 403);
    });

    it('renders the receipt printer management page for admins', async function () {
        const response = await admin('GET', '/receipt-printer');
        assert.strictEqual(response.status, 200);
        assert.match(await response.text(), /<h1>Bondrucker verwalten<\/h1>/);
    });

    it('rejects the device API without a generated or matching key', async function () {
        assert.strictEqual((await device('GET', '/jobs/next?ready=true', 'x')).status, 503);
        const key = await createKey();
        assert.strictEqual((await device('GET', '/jobs/next?ready=true', 'wrong')).status, 401);
        assert.strictEqual((await fetch(base + '/receipt-printer/device/jobs/next')).status, 401);
        assert.strictEqual((await device('GET', '/jobs/next?ready=false', key)).status, 204);
    });

    it('stores only a hash and invalidates the old key on regeneration', async function () {
        const first = await createKey();
        const stored = await ReceiptPrinterStatus.findById('receipt-printer').lean();
        assert.ok(stored.deviceKeyHash);
        assert.notStrictEqual(stored.deviceKeyHash, first);
        const second = await createKey();
        assert.strictEqual((await device('GET', '/jobs/next?ready=false', first)).status, 401);
        assert.strictEqual((await device('GET', '/jobs/next?ready=false', second)).status, 204);
    });

    it('queues a job, hands it out only when ready and records the result', async function () {
        const key = await createKey();
        const created = await admin('POST', '/receipt-printer/jobs', { type: 'text', text: 'Hallo' });
        assert.strictEqual(created.status, 201);
        const { id } = await created.json();

        assert.strictEqual((await device('GET', '/jobs/next?ready=false', key)).status, 204);
        const claimed = await device('GET', '/jobs/next?ready=true', key);
        assert.strictEqual(claimed.status, 200);
        assert.strictEqual((await claimed.json()).id, id);
        assert.strictEqual((await device('GET', '/jobs/next?ready=true', key)).status, 204);

        assert.strictEqual((await device('POST', `/jobs/${id}/result`, key, { success: true })).status, 200);
        assert.strictEqual((await ReceiptPrinterJob.findById(id)).status, 'completed');

        const status = await (await admin('GET', '/receipt-printer/status')).json();
        assert.strictEqual(status.online, true);
        assert.strictEqual(status.deviceKeyConfigured, true);
    });

    it('reports the same legacy connection state in the overview and lightweight endpoint', async function () {
        const key = await createKey();
        assert.deepStrictEqual(await (await admin('GET', '/receipt-printer/connection')).json(), { online: false, ready: false });
        await device('GET', '/jobs/next?ready=false', key);
        assert.deepStrictEqual(await (await admin('GET', '/receipt-printer/connection')).json(), { online: true, ready: false });
        assert.strictEqual((await (await admin('GET', '/receipt-printer/status')).json()).online, true);
        await ReceiptPrinterStatus.updateOne({ _id: 'receipt-printer' }, { lastSeenAt: new Date(Date.now() - 46000) });
        assert.deepStrictEqual(await (await admin('GET', '/receipt-printer/connection')).json(), { online: false, ready: false });
        assert.strictEqual((await (await admin('GET', '/receipt-printer/status')).json()).online, false);
    });

    it('redacts sensitive payloads after a legacy HTTP result', async function () {
        const key = await createKey();
        const job = await ReceiptPrinterJob.create({
            type: 'receipt', payload: { secret: 'ABC123' }, status: 'printing', sensitive: true
        });
        assert.strictEqual((await device('POST', `/jobs/${job.id}/result`, key, { success: true, message: 'ABC123' })).status, 200);
        const stored = await ReceiptPrinterJob.findById(job.id).lean();
        assert.deepStrictEqual(stored.payload, { redacted: true });
        assert.strictEqual(stored.message, '');
        const overview = await (await admin('GET', '/receipt-printer/status')).text();
        assert.ok(!overview.includes('ABC123'));
    });

    it('rejects invalid job input', async function () {
        const res = await admin('POST', '/receipt-printer/jobs', { type: 'text', text: ' ' });
        assert.strictEqual(res.status, 400);
    });

    it('queues receipt markup and exposes its text and logo in the overview', async function () {
        const markup = '<receipt><text size="2">Hallo</text><logo id="##" /></receipt>';
        const response = await admin('POST', '/receipt-printer/jobs', { type: 'receipt', markup });
        assert.strictEqual(response.status, 201);
        const { id } = await response.json();
        const job = await ReceiptPrinterJob.findById(id).lean();
        assert.strictEqual(job.payload.version, 1);
        assert.strictEqual(job.payload.blocks[1].id, '##');
        const status = await (await admin('GET', '/receipt-printer/status')).json();
        assert.strictEqual(status.jobs[0].summary, 'Hallo\n[Logo ##]');
        const invalid = await admin('POST', '/receipt-printer/jobs', { type: 'receipt', markup: '<receipt><script /></receipt>' });
        assert.strictEqual(invalid.status, 400);
        assert.strictEqual(await ReceiptPrinterJob.countDocuments(), 1);
    });

    it('shows QR and barcode contents in the job overview', async function () {
        const markup = '<receipt><qr>https://example.com</qr><barcode>12345</barcode></receipt>';
        const response = await admin('POST', '/receipt-printer/jobs', { type: 'receipt', markup });
        assert.strictEqual(response.status, 201);
        const status = await (await admin('GET', '/receipt-printer/status')).json();
        assert.strictEqual(status.jobs[0].summary, '[QR-Code: https://example.com]\n[Barcode: 12345]');
    });

    it('lets only admins delete finished jobs without affecting the queue or uncertain jobs', async function () {
        const statuses = ['queued', 'queued', 'printing', 'completed', 'failed', 'uncertain'];
        await ReceiptPrinterJob.insertMany(statuses.map(status => ({
            type: 'text', payload: { lines: [] }, status
        })));
        const url = base + '/receipt-printer/jobs/history';
        assert.strictEqual((await fetch(url, { method: 'DELETE', redirect: 'manual' })).status, 401);
        assert.strictEqual((await fetch(url, {
            method: 'DELETE', headers: { Cookie: testEnv.adminCookie('user') }, redirect: 'manual'
        })).status, 403);
        assert.strictEqual(await ReceiptPrinterJob.countDocuments(), 6);

        const response = await admin('DELETE', '/receipt-printer/jobs/history');
        assert.strictEqual(response.status, 200);
        assert.strictEqual((await response.json()).deletedCount, 2);
        const remaining = await ReceiptPrinterJob.find().lean();
        assert.deepStrictEqual(remaining.map(job => job.status).sort(), ['printing', 'queued', 'queued', 'uncertain']);
        assert.strictEqual((await (await admin('DELETE', '/receipt-printer/jobs/history')).json()).deletedCount, 0);
    });
});
