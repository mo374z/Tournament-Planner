const crypto = require('crypto');
const express = require('express');
const mongoose = require('mongoose');
const { commonMiddleware } = require('../middleware/auth');
const { createReceiptPrinterPayload } = require('../services/receiptPrinterJobs');
require('../models/ReceiptPrinter');
const printerSocket = require('../services/receiptPrinterSocket');

const ReceiptPrinterJob = mongoose.model('ReceiptPrinterJob');
const ReceiptPrinterStatus = mongoose.model('ReceiptPrinterStatus');
const STATUS_ID = 'receipt-printer';
const adminRouter = express.Router();
const deviceRouter = express.Router();

commonMiddleware(adminRouter, ['admin']);

const { hashKey } = printerSocket;

async function requireEnabled(req, res, next) {
    try {
        if (!(await printerSocket.isPrinterEnabled())) {
            return res.status(403).send('Der Bondrucker ist in den Einstellungen deaktiviert.');
        }
        next();
    } catch (error) {
        console.error('Bondrucker-Einstellung konnte nicht geprüft werden:', error);
        res.status(500).send('Bondrucker-Einstellung konnte nicht geprüft werden.');
    }
}

// The key is generated on the website and only its hash is stored, so no server configuration is needed
async function verifyDeviceKey(req, res, next) {
    try {
        const match = (req.get('authorization') || '').match(/^Bearer (.+)$/i);
        if (!match) {
            return res.status(401).json({ error: 'Geräte-Schlüssel fehlt.' });
        }

        const printer = await ReceiptPrinterStatus.findById(STATUS_ID).lean();
        if (!printer || !printer.deviceKeyHash) {
            return res.status(503).json({ error: 'Es wurde noch kein Geräte-Schlüssel auf der Webseite erzeugt.' });
        }

        const provided = Buffer.from(hashKey(match[1]));
        const expected = Buffer.from(printer.deviceKeyHash);
        if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
            return res.status(401).json({ error: 'Geräte-Schlüssel ist ungültig.' });
        }
        next();
    } catch (error) {
        console.error('Geräte-Schlüssel konnte nicht geprüft werden:', error);
        res.status(500).json({ error: 'Geräte-Schlüssel konnte nicht geprüft werden.' });
    }
}

function jobSummary(job) {
    if (job.sensitive) return '[Team-Zugangscode]';
    if (job.type === 'receipt') {
        return job.payload.blocks.map(block => {
            if (block.type === 'text') return block.text;
            if (block.type === 'logo') return `[Logo ${block.id}]`;
            if (block.type === 'qr') return `[QR-Code: ${block.data}]`;
            if (block.type === 'barcode') return `[Barcode: ${block.data}]`;
            return `[Vorschub ${block.lines}]`;
        }).join('\n');
    }
    if (job.type === 'text') {
        return job.payload.lines
            .map(line => line.map(run => run.t).join(''))
            .join('\n');
    }
    return job.payload.data;
}

function serializeJob(job) {
    return {
        id: job._id.toString(),
        type: job.type,
        summary: jobSummary(job),
        status: job.status,
        message: job.sensitive ? '' : job.message,
        createdAt: job.createdAt.toLocaleString('de-DE', { timeZone: 'Europe/Berlin' })
    };
}

async function loadOverview() {
    const [printer, jobs] = await Promise.all([
        ReceiptPrinterStatus.findById(STATUS_ID).lean(),
        ReceiptPrinterJob.find({}).sort({ createdAt: -1 }).limit(20).lean()
    ]);
    const connection = printerSocket.printerConnection(printer);
    return {
        online: connection.online,
        ready: connection.ready,
        deviceKeyConfigured: !!printer && !!printer.deviceKeyHash,
        deviceKeyCreatedAt: printer && printer.deviceKeyCreatedAt
            ? printer.deviceKeyCreatedAt.toLocaleString('de-DE', { timeZone: 'Europe/Berlin' })
            : '',
        jobs: jobs.map(serializeJob)
    };
}

adminRouter.get('/connection', async (req, res) => {
    try {
        res.json(await printerSocket.getPrinterConnection());
    } catch (error) {
        console.error('Receipt-Printer-Verbindung konnte nicht geprüft werden:', error);
        res.status(500).json({ error: 'Druckerverbindung konnte nicht geprüft werden.' });
    }
});

adminRouter.use(requireEnabled);

adminRouter.get('/', async (req, res) => {
    try {
        const overview = await loadOverview();
        res.render('layouts/receiptPrinterManagement', {
            jobs: overview.jobs,
            printerOnline: overview.online,
            printerReady: overview.ready,
            deviceKeyConfigured: overview.deviceKeyConfigured,
            deviceKeyCreatedAt: overview.deviceKeyCreatedAt
        });
    } catch (error) {
        console.error('Bondruckerverwaltung konnte nicht geladen werden:', error);
        res.status(500).send('Die Bondruckerverwaltung konnte nicht geladen werden.');
    }
});

adminRouter.get('/status', async (req, res) => {
    try {
        res.json(await loadOverview());
    } catch (error) {
        console.error('Receipt-Printer-Status konnte nicht geladen werden:', error);
        res.status(500).json({ error: 'Status konnte nicht geladen werden.' });
    }
});

adminRouter.post('/jobs', async (req, res) => {
    try {
        const job = await ReceiptPrinterJob.create(createReceiptPrinterPayload(req.body.type, req.body));
        printerSocket.dispatch();
        res.status(201).json({ id: job._id.toString(), status: job.status });
    } catch (error) {
        if (error instanceof TypeError) {
            return res.status(400).json({ error: error.message });
        }
        console.error('Druckauftrag konnte nicht angelegt werden:', error);
        res.status(500).json({ error: 'Druckauftrag konnte nicht angelegt werden.' });
    }
});

adminRouter.delete('/jobs/history', async (req, res) => {
    try {
        const result = await ReceiptPrinterJob.deleteMany({ status: { $in: ['completed', 'failed'] } });
        res.json({ deletedCount: result.deletedCount });
    } catch (error) {
        console.error('Druckverlauf konnte nicht geleert werden:', error);
        res.status(500).json({ error: 'Druckverlauf konnte nicht geleert werden.' });
    }
});

// Creates a new key (replacing the old one). It is returned only once; the database keeps just its hash.
adminRouter.post('/device-key', async (req, res) => {
    try {
        const key = crypto.randomBytes(24).toString('hex');
        await ReceiptPrinterStatus.findByIdAndUpdate(STATUS_ID, {
            $set: { deviceKeyHash: hashKey(key), deviceKeyCreatedAt: new Date() }
        }, { upsert: true, setDefaultsOnInsert: true });
        printerSocket.disconnectPrinter();
        res.json({ key });
    } catch (error) {
        console.error('Geräte-Schlüssel konnte nicht erzeugt werden:', error);
        res.status(500).json({ error: 'Geräte-Schlüssel konnte nicht erzeugt werden.' });
    }
});

deviceRouter.use(requireEnabled, verifyDeviceKey);

deviceRouter.get('/jobs/next', async (req, res) => {
    try {
        const ready = req.query.ready === 'true';
        await ReceiptPrinterStatus.findByIdAndUpdate(STATUS_ID, {
            $set: { lastSeenAt: new Date(), ready }
        });

        if (!ready) {
            return res.status(204).end();
        }

        const job = await ReceiptPrinterJob.findOneAndUpdate(
            { status: 'queued' },
            { $set: { status: 'printing', startedAt: new Date() } },
            { sort: { createdAt: 1 }, returnDocument: 'after' }
        ).lean();

        if (!job) {
            return res.status(204).end();
        }
        res.json({ id: job._id.toString(), type: job.type, payload: job.payload });
    } catch (error) {
        console.error('Druckauftrag konnte nicht an den ESP32 übergeben werden:', error);
        res.status(500).json({ error: 'Druckauftrag konnte nicht abgeholt werden.' });
    }
});

deviceRouter.post('/jobs/:id/result', async (req, res) => {
    if (typeof req.body.success !== 'boolean') {
        return res.status(400).json({ error: 'Das Druckergebnis muss success enthalten.' });
    }

    try {
        const job = await ReceiptPrinterJob.findOneAndUpdate(
            { _id: req.params.id, status: { $in: ['printing', 'uncertain'] } },
            {
                $set: {
                    status: req.body.success ? 'completed' : 'failed',
                    message: typeof req.body.message === 'string' ? req.body.message.slice(0, 300) : '',
                    finishedAt: new Date()
                }
            },
            { returnDocument: 'after' }
        );
        if (!job) {
            return res.status(404).json({ error: 'Aktiver Druckauftrag nicht gefunden.' });
        }
        await printerSocket.redactSensitiveJob(job._id);
        res.json({ ok: true });
    } catch (error) {
        console.error('Druckergebnis konnte nicht gespeichert werden:', error);
        res.status(500).json({ error: 'Druckergebnis konnte nicht gespeichert werden.' });
    }
});

module.exports = { adminRouter, deviceRouter };
