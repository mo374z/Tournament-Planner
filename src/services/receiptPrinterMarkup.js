const { SaxesParser } = require('saxes');

const MAX_MARKUP_LENGTH = 6000;
const MAX_BLOCKS = 60;
const MAX_TEXT_LENGTH = 2000;
const MAX_PROTOCOL_BYTES = 12000;

function escapeXml(value) {
    return value.replace(/[&<>"']/g, character => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'
    })[character]);
}

function parseReceiptMarkup(markup) {
    if (typeof markup !== 'string' || !markup.trim()) throw new TypeError('Bon-Syntax fehlt.');
    if (markup.length > MAX_MARKUP_LENGTH) throw new TypeError('Bon-Syntax ist zu lang (höchstens 6000 Zeichen).');

    const blocks = [];
    const stack = [];
    let cutmode = 'partial';
    let textBlock;
    let codeBlock;
    let textLength = 0;
    const parser = new SaxesParser();

    function attributes(tag, allowed) {
        for (const name of Object.keys(tag.attributes)) {
            if (!allowed.includes(name)) throw new TypeError(`Unbekanntes Attribut "${name}" bei <${tag.name}>.`);
        }
        return tag.attributes;
    }

    function choice(value, allowed, label, defaultValue) {
        if (value === undefined) return defaultValue;
        if (!allowed.includes(value)) throw new TypeError(`Ungültiger Wert für ${label}: "${value}".`);
        return value;
    }

    function add(block) {
        if (blocks.length >= MAX_BLOCKS) throw new TypeError('Ein Bon darf höchstens 60 Blöcke enthalten.');
        blocks.push(block);
    }

    function integer(value, label, defaultValue, min, max) {
        if (value === undefined) return defaultValue;
        if (!/^[1-9]\d*$/.test(value) || Number(value) < min || Number(value) > max) {
            throw new TypeError(`Ungültiger Wert für ${label}: "${value}".`);
        }
        return Number(value);
    }

    parser.on('doctype', () => { throw new TypeError('DOCTYPE ist in der Bon-Syntax nicht erlaubt.'); });
    parser.on('opentag', tag => {
        const parent = stack[stack.length - 1];
        if (!parent && tag.name === 'receipt') {
            const attrs = attributes(tag, ['cut']);
            cutmode = choice(attrs.cut, ['partial', 'full', 'none'], 'cut', 'partial');
        } else if (parent === 'receipt' && tag.name === 'text') {
            const attrs = attributes(tag, ['align', 'size', 'bold', 'underline']);
            textBlock = {
                type: 'text',
                text: '',
                align: choice(attrs.align, ['left', 'center', 'right'], 'align', 'left'),
                size: Number(choice(attrs.size, ['1', '2', '3', '4', '5', '6', '7', '8'], 'size', '1')),
                bold: choice(attrs.bold, ['true', 'false'], 'bold', 'false') === 'true',
                underline: choice(attrs.underline, ['true', 'false'], 'underline', 'false') === 'true'
            };
        } else if (parent === 'receipt' && (tag.name === 'qr' || tag.name === 'barcode')) {
            if (tag.name === 'qr') {
                const attrs = attributes(tag, ['align', 'size', 'ec']);
                codeBlock = {
                    type: 'qr', data: '',
                    align: choice(attrs.align, ['left', 'center', 'right'], 'align', 'center'),
                    size: integer(attrs.size, 'size', 6, 1, 16),
                    ec: choice(attrs.ec, ['L', 'M', 'Q', 'H'], 'ec', 'M')
                };
            } else {
                const attrs = attributes(tag, ['align', 'width', 'height']);
                codeBlock = {
                    type: 'barcode', data: '',
                    align: choice(attrs.align, ['left', 'center', 'right'], 'align', 'center'),
                    width: integer(attrs.width, 'width', 2, 2, 6),
                    height: integer(attrs.height, 'height', 80, 1, 255)
                };
            }
        } else if (parent === 'receipt' && tag.name === 'logo') {
            const attrs = attributes(tag, ['id', 'scale', 'align']);
            if (typeof attrs.id !== 'string' || !/^[\x20-\x7e]{2}$/.test(attrs.id)) {
                throw new TypeError('Die Logo-ID muss aus genau zwei druckbaren ASCII-Zeichen bestehen.');
            }
            const scale = choice(attrs.scale, ['1x1', '1x2', '2x1', '2x2'], 'scale', '1x1');
            add({
                type: 'logo', id: attrs.id,
                scaleX: Number(scale[0]), scaleY: Number(scale[2]),
                align: choice(attrs.align, ['left', 'center', 'right'], 'align', 'left')
            });
        } else if (parent === 'receipt' && tag.name === 'feed') {
            const attrs = attributes(tag, ['lines']);
            const lines = choice(attrs.lines, ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'], 'lines', '1');
            add({ type: 'feed', lines: Number(lines) });
        } else {
            throw new TypeError(`Element <${tag.name}> ist hier nicht erlaubt.`);
        }
        stack.push(tag.name);
    });

    function onText(value) {
        if (stack[stack.length - 1] === 'text') {
            textBlock.text += value;
            textLength += value.length;
            if (textLength > MAX_TEXT_LENGTH) throw new TypeError('Der Bon darf höchstens 2000 Textzeichen enthalten.');
            if (!/^[\x20-\x7e\näöüÄÖÜß€]*$/.test(value)) {
                throw new TypeError('Text enthält nicht unterstützte Zeichen. Erlaubt sind ASCII, deutsche Umlaute, ß, € und Zeilenumbrüche.');
            }
        } else if (stack[stack.length - 1] === 'qr' || stack[stack.length - 1] === 'barcode') {
            codeBlock.data += value;
        } else if (value.trim()) {
            throw new TypeError('Inhalt muss innerhalb von <text>, <qr> oder <barcode> stehen.');
        }
    }
    parser.on('text', onText);
    parser.on('cdata', onText);
    parser.on('closetag', tag => {
        if (tag.name === 'text') {
            if (!textBlock.text.trim()) throw new TypeError('Ein Textblock darf nicht leer sein.');
            add(textBlock);
            textBlock = undefined;
        } else if (tag.name === 'qr' || tag.name === 'barcode') {
            codeBlock.data = codeBlock.data.trim();
            if (!codeBlock.data) throw new TypeError(`${tag.name === 'qr' ? 'QR-Code' : 'Barcode'} darf nicht leer sein.`);
            if (tag.name === 'qr' && Buffer.byteLength(codeBlock.data, 'utf8') > 500) {
                throw new TypeError('QR-Code darf höchstens 500 UTF-8-Bytes enthalten.');
            }
            if (tag.name === 'barcode' &&
                (codeBlock.data.length > 80 || !/^[\x20-\x7e]+$/.test(codeBlock.data))) {
                throw new TypeError('Barcode darf höchstens 80 druckbare ASCII-Zeichen enthalten.');
            }
            add(codeBlock);
            codeBlock = undefined;
        }
        stack.pop();
    });

    try {
        parser.write(markup).close();
    } catch (error) {
        if (error instanceof TypeError) throw error;
        throw new TypeError(`Ungültige Bon-Syntax: ${error.message}`);
    }
    if (!blocks.length) throw new TypeError('Der Bon muss mindestens einen Block enthalten.');
    const version = blocks.some(block => block.type === 'qr' || block.type === 'barcode') ? 2 : 1;
    const payload = { version, blocks, cutmode };
    if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > MAX_PROTOCOL_BYTES) {
        throw new TypeError('Der Bon ist für die Übertragung zu groß (höchstens 12000 UTF-8-Bytes).');
    }
    return payload;
}

module.exports = { parseReceiptMarkup, escapeXml };
