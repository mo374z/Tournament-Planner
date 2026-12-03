const assert = require('assert');
const { blockedFor, recordFail, MAX_FAILS, WINDOW_MS } = require('../src/middleware/loginLimiter');

describe('loginLimiter', () => {
    it('sperrt nach MAX_FAILS Fehlversuchen und gibt nach Ablauf des Fensters wieder frei', () => {
        const t0 = 1000000;
        for (let i = 0; i < MAX_FAILS - 1; i++) recordFail('1.2.3.4', t0);
        assert.strictEqual(blockedFor('1.2.3.4', t0), 0);
        recordFail('1.2.3.4', t0);
        assert.strictEqual(blockedFor('1.2.3.4', t0), WINDOW_MS / 1000);
        assert.strictEqual(blockedFor('5.6.7.8', t0), 0);              // andere IP bleibt frei
        assert.strictEqual(blockedFor('1.2.3.4', t0 + WINDOW_MS), 0);  // Fenster abgelaufen
        recordFail('1.2.3.4', t0 + WINDOW_MS);
        assert.strictEqual(blockedFor('1.2.3.4', t0 + WINDOW_MS), 0);  // Zähler startet neu
    });
});
