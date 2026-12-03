process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const assert = require('assert');
const express = require('express');
const cookieParser = require('cookie-parser');

describe('teamCookie', () => {
    let server, url;
    before((done) => {
        const app = express();
        app.use(cookieParser());   // wie der "/"-Router in index.js: ohne Secret, läuft zuerst
        app.use(require('../src/middleware/teamCookie'));
        app.get('/set', (req, res) => res.cookie('myTeamId', 'team1', { signed: true }).end());
        app.get('/get', (req, res) => res.send(String(req.cookies.myTeamId)));
        server = app.listen(0, () => { url = 'http://127.0.0.1:' + server.address().port; done(); });
    });
    after(() => server.close());

    const get = async (cookie) => (await fetch(url + '/get', { headers: { cookie } })).text();

    it('setzt und liest das signierte Cookie, obwohl vorher cookieParser() ohne Secret lief', async () => {
        const res = await fetch(url + '/set');
        assert.strictEqual(res.status, 200);
        assert.strictEqual(await get(res.headers.get('set-cookie').split(';')[0]), 'team1');
    });

    it('lehnt unsignierte und gefälschte Cookies ab', async () => {
        assert.strictEqual(await get('myTeamId=team1'), 'undefined');
        assert.strictEqual(await get('myTeamId=s%3Ateam1.gefaelscht'), 'undefined');
    });
});
