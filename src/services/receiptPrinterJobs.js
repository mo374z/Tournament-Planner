const { parseReceiptMarkup } = require('./receiptPrinterMarkup');

function requiredText(value, label, maxLength) {
    if (typeof value !== 'string') {
        throw new TypeError(`${label} fehlt.`);
    }

    const text = value.trim();
    if (!text) {
        throw new TypeError(`${label} darf nicht leer sein.`);
    }
    if (text.length > maxLength) {
        throw new TypeError(`${label} darf höchstens ${maxLength} Zeichen lang sein.`);
    }
    return text;
}

function createReceiptPrinterPayload(type, input) {
    if (!input || typeof input !== 'object') {
        input = {};
    }

    switch (type) {
        case 'receipt':
            return { type, payload: parseReceiptMarkup(input.markup) };
        case 'text': {
            const text = requiredText(input.text, 'Text', 1000);
            const lines = text.split(/\r?\n/);
            if (lines.length > 40) {
                throw new TypeError('Der Text darf höchstens 40 Zeilen enthalten.');
            }
            return {
                type,
                payload: {
                    lines: lines.map(line => [{ t: line, b: false, u: false, g: false }]),
                    align: 0,
                    font: 0,
                    sizew: 0,
                    sizeh: 0,
                    doublestrike: false,
                    invert: false,
                    rotate90: false,
                    upsidedown: false,
                    cutmode: 'partial'
                }
            };
        }
        case 'qr':
            return {
                type,
                payload: {
                    data: requiredText(input.data, 'QR-Code-Inhalt', 500),
                    size: 6,
                    ec: 'M',
                    cutmode: 'partial'
                }
            };
        case 'barcode': {
            const data = requiredText(input.data, 'Barcode-Inhalt', 80);
            if (!/^[\x20-\x7E]+$/.test(data)) {
                throw new TypeError('Der Barcode darf nur druckbare ASCII-Zeichen enthalten.');
            }
            return {
                type,
                payload: {
                    data,
                    height: 80,
                    width: 2,
                    cutmode: 'partial'
                }
            };
        }
        default:
            throw new TypeError('Unbekannter Druckauftrag.');
    }
}

module.exports = { createReceiptPrinterPayload };
