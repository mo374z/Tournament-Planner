const { createReceiptPrinterPayload } = require('./receiptPrinterJobs');

function escapeXml(value) {
    return value.replace(/[&<>"']/g, character => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'
    })[character]);
}

function createTeamReceiptJob(team, kind, origin) {
    if (typeof team.name !== 'string' || !team.name.trim()) {
        throw new TypeError('Ein Team hat keinen gültigen Namen.');
    }
    const name = escapeXml(team.name);
    let markup;
    if (kind === 'name') {
        markup = `<receipt>
            <logo id="&amp;&amp;" scale="1x1" align="center" />
            <feed lines="1" />
            <text align="center" size="2" bold="true">${name}</text>
            <feed lines="5" />
        </receipt>`;
    } else if (kind === 'accessCode') {
        if (typeof team.accessCode !== 'string' || !team.accessCode.trim()) {
            throw new TypeError(`Für das Team „${team.name}“ ist kein druckbarer Zugangscode gespeichert.`);
        }
        if (typeof origin !== 'string') {
            throw new TypeError('Die Serveradresse für den MyTeam-QR-Code ist ungültig.');
        }
        let serverUrl;
        try {
            serverUrl = new URL(origin);
        } catch (error) {
            throw new TypeError('Die Serveradresse für den MyTeam-QR-Code ist ungültig.');
        }
        if (!['http:', 'https:'].includes(serverUrl.protocol) || serverUrl.origin !== origin) {
            throw new TypeError('Die Serveradresse für den MyTeam-QR-Code ist ungültig.');
        }
        const loginUrl = `${serverUrl.origin}/myteam/login`;
        markup = `<receipt>
            <logo id="&amp;&amp;" scale="1x1" align="center" />
            <text align="center" size="2" bold="true">Budeturnier 2027</text>
            <feed lines="1" />
            <text align="center" size="2" bold="false">${name}</text>
            <feed lines="1" />
            <text align="center">MyTeam Seite:</text>
            <qr align="center">${escapeXml(loginUrl)}</qr>
            <text align="center">Zugangscode:</text>
            <text align="center" size="2" bold="true">${escapeXml(team.accessCode)}</text>
            <logo id="##" scale="1x1" align="center" />
        </receipt>`;
    } else {
        throw new TypeError('Unbekannte Druckart.');
    }
    try {
        const job = createReceiptPrinterPayload('receipt', { markup });
        if (kind === 'accessCode') job.sensitive = true;
        return job;
    } catch (error) {
        if (error instanceof TypeError) {
            throw new TypeError(`Bon für das Team „${team.name}“ ist ungültig: ${error.message}`);
        }
        throw error;
    }
}

module.exports = { createTeamReceiptJob };
