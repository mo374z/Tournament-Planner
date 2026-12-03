// CSRF-Schutz zusätzlich zu den SameSite-Cookies: schreibende Anfragen müssen von der eigenen Seite kommen.
// Anfragen ohne Origin-Header (curl, Skripte) tragen keine fremden Browser-Cookies und bleiben erlaubt.
function isCrossSite(method, origin, host) {
    if (['GET', 'HEAD', 'OPTIONS'].includes(method) || !origin) return false;
    try { return new URL(origin).host !== host; } catch { return true; }
}

function sameOrigin(req, res, next) {
    if (isCrossSite(req.method, req.headers.origin, req.headers.host)) {
        return res.status(403).send('Anfrage von fremder Seite blockiert');
    }
    next();
}

module.exports = { sameOrigin, isCrossSite };
