const cookieParser = require('cookie-parser');
const { jwtSecretkey } = require('./auth');

// Das Team-Cookie ist signiert: Wer nur die (öffentlich sichtbare) Team-ID kennt, kann es nicht fälschen.
// Ungültige oder unsignierte Cookies werden wie "nicht angemeldet" behandelt.
// Bewusst nicht cookieParser(secret): Der läuft nicht mehr, sobald ein früherer Router (z. B. "/") schon
// cookieParser() ohne Secret benutzt hat, und dann wirft res.cookie(..., { signed: true }).
function teamCookie(req, res, next) {
  req.secret = jwtSecretkey;   // für res.cookie(..., { signed: true })
  req.cookies.myTeamId = cookieParser.signedCookies(req.cookies, jwtSecretkey).myTeamId || undefined;
  next();
}

module.exports = [cookieParser(), teamCookie];
