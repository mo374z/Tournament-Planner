const { createReceiptPrinterPayload } = require('./receiptPrinterJobs');

function escapeXml(value) {
    return value.replace(/[&<>"']/g, character => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'
    })[character]);
}

function createTeamReceiptJob(team, kind) {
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
        markup = `<receipt>
            <logo id="&amp;&amp;" scale="1x1" align="center" />
            <text align="center" size="2" bold="true">Budeturnier 2027</text>
            <feed lines="1" />
            <text align="center" size="2" bold="true">${name}</text>
            <text align="center">Zugangscode</text>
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
