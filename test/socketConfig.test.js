const assert = require('assert');
const { updateSocketConfig } = require('../src/config/socketConfig');

describe('socketConfig', () => {
  it('ohne PUBLIC_URL wie bisher', () => {
    assert.deepStrictEqual(updateSocketConfig([], {}), {
      protocol: 'http', host: 'localhost', socketPort: 2053, port: 3000, listenSocketPort: 2053, useHttps: false,
    });
    const https = updateSocketConfig(['--https', '--socket-port', '2054'], {});
    assert.strictEqual(https.useHttps, true);
    assert.strictEqual(https.port, 2443);
    assert.strictEqual(https.socketPort, 2054);
  });

  it('mit PUBLIC_URL: Browser nutzt die Proxy-Adresse, Node bleibt bei HTTP', () => {
    const cfg = updateSocketConfig(['--https'], { PUBLIC_URL: 'https://turnier.example' });
    assert.deepStrictEqual(
      [cfg.protocol, cfg.host, cfg.socketPort, cfg.listenSocketPort, cfg.useHttps],
      ['https', 'turnier.example', 443, 2053, false]);
    assert.strictEqual(updateSocketConfig([], { PUBLIC_URL: 'http://localhost' }).socketPort, 80);
    assert.strictEqual(updateSocketConfig([], { PUBLIC_URL: 'http://localhost:8080' }).socketPort, 8080);
  });
});
