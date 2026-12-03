const assert = require('assert');
const { isCrossSite } = require('../src/middleware/sameOrigin');

describe('sameOrigin', () => {
    it('blockiert nur schreibende Anfragen von fremden Seiten', () => {
        assert.strictEqual(isCrossSite('POST', 'https://turnier.de', 'turnier.de'), false);
        assert.strictEqual(isCrossSite('POST', 'http://localhost:3000', 'localhost:3000'), false);
        assert.strictEqual(isCrossSite('POST', 'https://boese.de', 'turnier.de'), true);
        assert.strictEqual(isCrossSite('POST', 'http://localhost:3000', 'localhost'), true);   // anderer Port
        assert.strictEqual(isCrossSite('DELETE', 'null', 'turnier.de'), true);
        assert.strictEqual(isCrossSite('GET', 'https://boese.de', 'turnier.de'), false);       // lesend
        assert.strictEqual(isCrossSite('POST', undefined, 'turnier.de'), false);               // kein Browser
    });
});
