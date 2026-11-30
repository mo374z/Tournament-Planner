// Bremst Passwort-Raten: nach MAX_FAILS Fehlversuchen pro IP ist der Login bis zum Ablauf des Fensters gesperrt.
// ponytail: Zähler liegt im Speicher eines Prozesses und ist nach einem Neustart leer.
// Bei mehreren App-Instanzen -> express-rate-limit mit gemeinsamem Store (Redis/Mongo).
const MAX_FAILS = 10;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_ENTRIES = 10000;

const fails = new Map(); // ip -> { count, resetAt }

// Sekunden bis zur Freigabe, 0 = nicht gesperrt
function blockedFor(ip, now = Date.now()) {
    const entry = fails.get(ip);
    if (!entry) return 0;
    if (entry.resetAt <= now) { fails.delete(ip); return 0; }
    return entry.count >= MAX_FAILS ? Math.ceil((entry.resetAt - now) / 1000) : 0;
}

function recordFail(ip, now = Date.now()) {
    const entry = fails.get(ip);
    if (entry && entry.resetAt > now) { entry.count++; return; }
    if (fails.size >= MAX_ENTRIES) {   // Speicher begrenzen: abgelaufene Einträge wegräumen
        for (const [key, e] of fails) if (e.resetAt <= now) fails.delete(key);
        if (fails.size >= MAX_ENTRIES) fails.clear();
    }
    fails.set(ip, { count: 1, resetAt: now + WINDOW_MS });
}

module.exports = { blockedFor, recordFail, MAX_FAILS, WINDOW_MS };
