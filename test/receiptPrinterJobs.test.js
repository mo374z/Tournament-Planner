const assert = require('assert');
const { createReceiptPrinterPayload } = require('../src/services/receiptPrinterJobs');

describe('receipt printer test job payloads', function () {
    it('converts multiline text to the format used by the ESP32 printer', function () {
        const job = createReceiptPrinterPayload('text', { text: 'Hallo\nTurnier' });
        assert.strictEqual(job.type, 'text');
        assert.deepStrictEqual(job.payload.lines, [
            [{ t: 'Hallo', b: false, u: false, g: false }],
            [{ t: 'Turnier', b: false, u: false, g: false }]
        ]);
        assert.strictEqual(job.payload.cutmode, 'partial');
    });

    it('rejects empty and unsupported printer jobs', function () {
        assert.throws(() => createReceiptPrinterPayload('text', { text: '  ' }), /darf nicht leer sein/);
        assert.throws(() => createReceiptPrinterPayload('image', {}), /Unbekannter Druckauftrag/);
    });

    it('rejects barcode content the firmware cannot encode safely', function () {
        assert.throws(() => createReceiptPrinterPayload('barcode', { data: 'Ã¤' }), /ASCII-Zeichen/);
    });
});
