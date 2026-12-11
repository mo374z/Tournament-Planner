const assert = require('assert');
const { createReceiptPrinterPayload } = require('../src/services/receiptPrinterJobs');
const { createTeamReceiptJob } = require('../src/services/teamReceiptJobs');

describe('receipt markup', function () {
    it('converts markup into ordered, versioned printer blocks', function () {
        const job = createReceiptPrinterPayload('receipt', {
            markup: `<receipt cut="none">
                <text align="center" size="2" bold="true">Grüße &amp; Teams</text>
                <logo id="##" scale="1x1" align="center" />
                <feed lines="2" />
                <text>Preis: 5 €</text>
            </receipt>`
        });
        assert.deepStrictEqual(job, {
            type: 'receipt',
            payload: {
                version: 1,
                cutmode: 'none',
                blocks: [
                    { type: 'text', text: 'Grüße & Teams', align: 'center', size: 2, bold: true, underline: false },
                    { type: 'logo', id: '##', scaleX: 1, scaleY: 1, align: 'center' },
                    { type: 'feed', lines: 2 },
                    { type: 'text', text: 'Preis: 5 €', align: 'left', size: 1, bold: false, underline: false }
                ]
            }
        });
    });

    it('rejects malformed or unsupported receipt syntax without producing a job', function () {
        const invalid = [
            '<receipt><text>Unclosed</receipt>',
            '<receipt><script>no</script></receipt>',
            '<receipt><text size="9">Test</text></receipt>',
            '<receipt><text>🙂</text></receipt>',
            '<receipt><text>&#27;@</text></receipt>',
            '<receipt><logo id="#" /></receipt>',
            '<receipt><logo id="##" scale="3x1" /></receipt>',
            '<!DOCTYPE receipt [<!ENTITY x "test">]><receipt><text>&x;</text></receipt>',
            '<receipt>raw text</receipt>',
            '<receipt></receipt>'
        ];
        for (const markup of invalid) {
            assert.throws(() => createReceiptPrinterPayload('receipt', { markup }), TypeError, markup);
        }
    });

    it('enforces receipt size limits', function () {
        assert.throws(() => createReceiptPrinterPayload('receipt', {
            markup: `<receipt><text>${'x'.repeat(2001)}</text></receipt>`
        }), /2000/);
        assert.throws(() => createReceiptPrinterPayload('receipt', {
            markup: `<receipt>${'<feed />'.repeat(61)}</receipt>`
        }), /60/);
    });

    it('parses QR and Code 128 blocks in order with escaped content and explicit formatting', function () {
        const job = createReceiptPrinterPayload('receipt', {
            markup: '<receipt><text>Bon</text><qr size="8" ec="Q" align="left">https://example.com/?a=1&amp;b=2</qr><barcode width="3" height="120" align="right">ABC{123</barcode></receipt>'
        });
        assert.strictEqual(job.payload.version, 2);
        assert.deepStrictEqual(job.payload.blocks.slice(1), [
            { type: 'qr', data: 'https://example.com/?a=1&b=2', align: 'left', size: 8, ec: 'Q' },
            { type: 'barcode', data: 'ABC{123', align: 'right', width: 3, height: 120 }
        ]);
    });

    it('validates QR and barcode contents, options, and limits', function () {
        const parse = markup => createReceiptPrinterPayload('receipt', { markup });
        const defaults = parse('<receipt><qr>abc</qr><barcode>123</barcode></receipt>');
        assert.deepStrictEqual(defaults.payload.blocks, [
            { type: 'qr', data: 'abc', align: 'center', size: 6, ec: 'M' },
            { type: 'barcode', data: '123', align: 'center', width: 2, height: 80 }
        ]);
        assert.doesNotThrow(() => parse(`<receipt><qr>${'ä'.repeat(250)}</qr></receipt>`));
        const invalid = [
            '<receipt><qr> </qr></receipt>',
            '<receipt><qr size="17">x</qr></receipt>',
            '<receipt><qr ec="X">x</qr></receipt>',
            `<receipt><qr>${'ä'.repeat(251)}</qr></receipt>`,
            '<receipt><barcode>ä</barcode></receipt>',
            '<receipt><barcode width="1">123</barcode></receipt>',
            '<receipt><barcode height="256">123</barcode></receipt>',
            `<receipt><barcode>${'1'.repeat(81)}</barcode></receipt>`,
            `<receipt>${('<qr>' + '€'.repeat(166) + '</qr>').repeat(30)}</receipt>`
        ];
        for (const markup of invalid) assert.throws(() => parse(markup), TypeError, markup.slice(0, 100));
    });
});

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

    describe('team access code receipt', function () {
        it('uses the supplied HTTP origin, including its port, for the MyTeam QR code', function () {
            const job = createTeamReceiptJob({ name: 'Team A', accessCode: 'ABC123' }, 'accessCode', 'http://192.168.1.5:8080');
            assert.strictEqual(job.payload.blocks.find(block => block.type === 'qr').data, 'http://192.168.1.5:8080/myteam/login');
        });

        it('requires a valid origin for an access code receipt', function () {
            const team = { name: 'Team A', accessCode: 'ABC123' };
            for (const origin of [undefined, null, '', 'ftp://example.com', 'https://example.com/path', 'https://example.com?x=1']) {
                assert.throws(() => createTeamReceiptJob(team, 'accessCode', origin), /Serveradresse/);
            }
        });
    });

    it('rejects empty and unsupported printer jobs', function () {
        assert.throws(() => createReceiptPrinterPayload('text', { text: '  ' }), /darf nicht leer sein/);
        assert.throws(() => createReceiptPrinterPayload('image', {}), /Unbekannter Druckauftrag/);
    });

    it('rejects barcode content the firmware cannot encode safely', function () {
        assert.throws(() => createReceiptPrinterPayload('barcode', { data: 'Ã¤' }), /ASCII-Zeichen/);
    });
});
