const { SaxesParser } = require('saxes');

const MAX_MARKUP_LENGTH = 6000;
const MAX_BLOCKS = 60;
const MAX_TEXT_LENGTH = 2000;

function parseReceiptMarkup(markup) {
    if (typeof markup !== 'string' || !markup.trim()) throw new TypeError('Bon-Syntax fehlt.');
    if (markup.length > MAX_MARKUP_LENGTH) throw new TypeError('Bon-Syntax ist zu lang (höchstens 6000 Zeichen).');

    const blocks = [];
    const stack = [];
    let cutmode = 'partial';
    let textBlock;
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
        } else if (value.trim()) {
            throw new TypeError('Text muss innerhalb eines <text>-Elements stehen.');
        }
    }
    parser.on('text', onText);
    parser.on('cdata', onText);
    parser.on('closetag', tag => {
        if (tag.name === 'text') {
            if (!textBlock.text.trim()) throw new TypeError('Ein Textblock darf nicht leer sein.');
            add(textBlock);
            textBlock = undefined;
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
    return { version: 1, blocks, cutmode };
}

module.exports = { parseReceiptMarkup };
