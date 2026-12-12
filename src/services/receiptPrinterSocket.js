const crypto = require('crypto');
const mongoose = require('mongoose');
require('../models/ReceiptPrinter');

const Job = mongoose.model('ReceiptPrinterJob');
const Status = mongoose.model('ReceiptPrinterStatus');
const STATUS_ID = 'receipt-printer';
let namespace;
let active;
let connectionGeneration = 0;

function hashKey(key) {
    return crypto.createHash('sha256').update(key).digest('hex');
}

async function initializeReceiptPrinterSocket(io) {
    namespace = io.of('/receipt-printer');
    const recovery = (async () => {
        await Job.updateMany(
            { status: 'printing' },
            { $set: { status: 'uncertain', message: 'Server neu gestartet; Druckergebnis unklar.' } }
        );
        await Job.updateMany(
            { sensitive: true, status: { $in: ['completed', 'failed', 'uncertain'] } },
            { $set: { payload: { redacted: true }, message: '' } }
        );
    })();

    namespace.use(async (socket, next) => {
        try {
            await recovery;
            const generation = connectionGeneration;
            if (!(await isPrinterEnabled()) || generation !== connectionGeneration) {
                next(new Error('Bondrucker ist deaktiviert.'));
                setTimeout(() => socket.conn.close(), 0);
                return;
            }
            const key = socket.handshake.auth && socket.handshake.auth.key;
            if (typeof key !== 'string' || key.length !== 48) return next(new Error('Geräteschlüssel ungültig'));
            const status = await Status.findById(STATUS_ID).lean();
            const expected = status && status.deviceKeyHash;
            const actual = hashKey(key);
            if (!expected || expected.length !== actual.length ||
                !crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected))) {
                return next(new Error('Geräteschlüssel ungültig'));
            }
            if (generation !== connectionGeneration) {
                next(new Error('Bondrucker ist deaktiviert.'));
                setTimeout(() => socket.conn.close(), 0);
                return;
            }
            socket.data.connectionGeneration = generation;
            next();
        } catch (error) {
            console.error('Receipt-Printer-Anmeldung fehlgeschlagen:', error);
            next(new Error('Druckeranmeldung fehlgeschlagen'));
        }
    });

    namespace.on('connection', socket => {
        if (socket.data.connectionGeneration !== connectionGeneration) {
            socket.disconnect(true);
            return;
        }
        if (active && active.connected) {
            console.log('[Receipt-Printer] Neue Verbindung ersetzt die bisherige.');
            active.disconnect(true);
        }
        active = socket;
        socket.data.ready = false;
        socket.data.busy = false;
        socket.data.claiming = false;
        socket.emit('printer-connected');
        console.log('[Receipt-Printer] ESP32 verbunden.');
        Status.updateOne({ _id: STATUS_ID }, { $unset: { lastSeenAt: 1 } }).catch(error => {
            console.error('Receipt-Printer-Status konnte nicht aktualisiert werden:', error);
        });

        socket.on('printer-ready', data => {
            if (!data || typeof data.ready !== 'boolean') return;
            socket.data.ready = data.ready;
            dispatch(socket);
        });

        socket.on('printer-result', async data => {
            if (!data || !mongoose.isValidObjectId(data.id) || typeof data.success !== 'boolean' ||
                typeof data.message !== 'string') {
                socket.emit('printer-error', { message: 'Ungültiges Druckergebnis.' });
                return;
            }
            try {
                const status = data.success ? 'completed' : 'failed';
                let job = await Job.findOneAndUpdate(
                    { _id: data.id, status: { $in: ['printing', 'uncertain'] } },
                    { $set: { status, message: data.message.slice(0, 300), finishedAt: new Date() } },
                    { returnDocument: 'after' }
                );
                if (!job) job = await Job.findOne({ _id: data.id, status });
                if (!job) {
                    socket.emit('printer-error', { message: 'Druckergebnis konnte keinem Auftrag zugeordnet werden.' });
                    return;
                }
                await redactSensitiveJob(job._id);
                socket.emit('printer-result-ack', { id: data.id });
                if (!socket.data.jobId || socket.data.jobId.toString() === data.id) {
                    socket.data.busy = false;
                    socket.data.jobId = undefined;
                }
                dispatch(socket);
            } catch (error) {
                console.error('Receipt-Printer-Ergebnis konnte nicht gespeichert werden:', error);
                socket.emit('printer-error', { message: 'Druckergebnis konnte nicht gespeichert werden; erneuter Versuch folgt.' });
            }
        });

        socket.on('disconnect', async () => {
            if (active === socket) active = undefined;
            console.log('[Receipt-Printer] ESP32 getrennt.');
            try {
                if (socket.data.jobId) await markUncertain(socket.data.jobId);
            } catch (error) {
                console.error('Receipt-Printer-Auftragsstatus konnte nicht aktualisiert werden:', error);
            }
        });
    });

    await recovery;
}

async function markUncertain(id) {
    await Job.updateOne(
        { _id: id, status: 'printing' },
        { $set: { status: 'uncertain', message: 'Verbindung unterbrochen; Druckergebnis unklar.' } }
    );
    await redactSensitiveJob(id);
}

async function redactSensitiveJob(id) {
    await Job.updateOne(
        { _id: id, sensitive: true, status: { $in: ['completed', 'failed', 'uncertain'] } },
        { $set: { payload: { redacted: true }, message: '' } }
    );
}

async function dispatch(socket = active) {
    if (!socket || !socket.connected || !socket.data.ready || socket.data.busy) return;
    if (socket.data.claiming) {
        socket.data.wake = true;
        return;
    }
    socket.data.claiming = true;
    try {
        const job = await Job.findOneAndUpdate(
            { status: 'queued' },
            { $set: { status: 'printing', startedAt: new Date() } },
            { sort: { createdAt: 1 }, returnDocument: 'after' }
        ).lean();
        if (!job) return;
        socket.data.jobId = job._id;
        socket.data.busy = true;
        if (!socket.connected) {
            await markUncertain(job._id);
            return;
        }
        socket.emit('printer-job', { id: job._id.toString(), type: job.type, payload: job.payload });
    } catch (error) {
        console.error('Receipt-Printer-Auftrag konnte nicht zugestellt werden:', error);
        if (socket.connected) socket.emit('printer-error', { message: 'Auftrag konnte nicht zugestellt werden.' });
    } finally {
        socket.data.claiming = false;
        if (socket.data.wake) {
            socket.data.wake = false;
            dispatch(socket);
        }
    }
}

function disconnectPrinter() {
    if (active) active.disconnect(true);
}

async function disablePrinter() {
    connectionGeneration++;
    disconnectPrinter();
    await Status.updateOne({ _id: STATUS_ID }, { $unset: { lastSeenAt: 1 }, $set: { ready: false } });
}

async function isPrinterEnabled() {
    const settings = await mongoose.model('MainSettings').findOne({}).select('receiptPrinterEnabled').lean();
    return !settings || settings.receiptPrinterEnabled !== false;
}

function printerConnection(status) {
    if (active && active.connected) return { online: true, ready: !!active.data.ready };
    const online = !!status && !!status.lastSeenAt && Date.now() - status.lastSeenAt.getTime() < 45000;
    return { online, ready: online && !!status.ready };
}

async function getPrinterConnection() {
    if (!(await isPrinterEnabled())) return { enabled: false, online: false, ready: false };
    return printerConnection(await Status.findById(STATUS_ID).lean());
}

module.exports = { initializeReceiptPrinterSocket, dispatch, disconnectPrinter, disablePrinter, isPrinterEnabled, printerConnection, getPrinterConnection, redactSensitiveJob, hashKey };
