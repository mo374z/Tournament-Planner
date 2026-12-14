# Tournament-Planner

Welcome to Tournament-Planner - your comprehensive solution for managing the legendary "Semadenger Budeturnier"! This web application streamlines tournament organization and provides real-time updates for participants and spectators alike.

## 🌟 Features

### Tournament Management
- **Game Scheduling**
  - Flexible group phase planning
  - Automated playoff brackets
  - Easy-to-use interface for match management

### Real-Time Updates
- **Live Scoring System**
  - Instant goal count updates
  - Real-time standings
  - Live match status
  - Elfmeterschießen bei Gleichstand: Startmannschaft wählen, Treffer und Fehlschüsse erfassen oder den letzten Schuss zurücknehmen. Nach fünf Schüssen pro Team wird bei Gleichstand paarweise weitergeschossen. Der Timer wird beim Start gestoppt. Das Ergebnis bleibt getrennt vom Spielstand gespeichert; währenddessen zeigt die Live-Seite das Elfmeterschießen statt der Werbung. Erst nach Entscheidung und Beenden des Elfmeterschießens kann das Spiel abgeschlossen werden. Gruppenspiele zählen für die Tabelle weiterhin als Unentschieden.

### User Experience
- **Cross-Platform Accessibility**
  - Responsive design for all devices
  - Mobile-friendly interface
  - Seamless desktop experience

### Küchendisplay
Jede Bestellung erhält eine fortlaufende Bestellnummer, die nach dem Bezahlen an der Kasse angezeigt wird. Küchenbestellungen zeigen dieselbe Nummer über dem Teamnamen. Beim Zurücksetzen der Produktverkäufe beginnt die Nummerierung wieder bei 1. Offene Küchenbestellungen bleiben dabei bestehen, sodass deren Nummern erneut vergeben werden können.

Unter **Einstellungen → Sounds → Sounds für Kasse** kann für neue Küchenbestellungen eine MP3-Datei hochgeladen, heruntergeladen, entfernt und der Ton aktiviert oder deaktiviert werden. Ohne Datei oder bei deaktiviertem Ton bleibt das Display stumm. Auf dem Küchendisplay kann der Ton mit **Ton aktivieren / testen** freigegeben und geprüft werden, bevor Bestellungen eintreffen.

### Bondrucker verwalten mit ESP32

Unter **Einstellungen → Kasse & Bondrucker → Bondrucker verwalten** können Administratoren Text-, QR-Code- und Barcode-Aufträge anlegen; dort gibt es auch den Link zur Produktverwaltung. Der ESP32 empfängt Druckaufträge über eine ausgehende Socket.IO-Verbindung; dafür muss kein Port zum ESP32 freigegeben werden. Unbestätigte Aufträge werden bei Verbindungsverlust oder Serverneustart als „Ergebnis unklar“ angezeigt und nicht automatisch erneut gedruckt.

Nach einer erfolgreichen Bestellung können Kassierer bei verbundenem Bondrucker über **Zettel drucken** einen Kassenbeleg mit Bestellnummer, Artikeln und Gesamtbetrag in die Druckwarteschlange einreihen. Die Bestätigung zeigt das Einreihen des Auftrags, nicht den abgeschlossenen Ausdruck.

Unter **Einstellungen → Kasse & Bondrucker** lässt sich der Bondrucker aktivieren oder deaktivieren. Beim Deaktivieren wird die Verbindung getrennt und die Druckerfunktionen sind nicht erreichbar; wartende Aufträge bleiben für eine spätere Aktivierung erhalten. Ein bereits an den Drucker übergebener Auftrag kann noch ausgedruckt werden und wird bei unterbrochener Verbindung als „Ergebnis unklar“ behandelt. Bestehende Installationen behalten den Drucker zunächst aktiviert.

Unter der Teamliste können bei verbundenem Bondrucker einzelne Teamnamen oder alle Teamnamen als separate Bons gedruckt werden. Der Zugangscode-Bon ist nur für ein einzelnes Team verfügbar und enthält einen QR-Code zur MyTeam-Anmeldung auf der im Browser verwendeten Serveradresse. Die Bons verwenden die im Drucker gespeicherten Logos `&&` und `##`; die Zugangscodes werden im Druckverlauf nicht angezeigt und nach Abschluss oder unklarem Ergebnis aus dem Auftrag entfernt. Solange ein solcher Auftrag wartet oder gedruckt wird, wird der Code zur Zustellung in der Warteschlange gespeichert. Ist der Drucker verbunden, aber noch nicht bereit, warten die Aufträge.

Mit **Druckverlauf leeren** können Administratoren abgeschlossene und fehlgeschlagene Aufträge löschen. Wartende, laufende und unklare Aufträge bleiben erhalten.

#### Bon-Syntax

Auf der Verwaltungsseite können Bons als XML-artige Syntax eingegeben werden:

```xml
<receipt cut="partial">
  <text align="center" size="2" bold="true">Budeturnier</text>
  <text>Willkommen &amp; viel Spaß!</text>
  <logo id="##" scale="1x1" align="center" />
  <qr align="center" size="6" ec="M">https://example.com</qr>
  <barcode align="center" width="2" height="80">123456</barcode>
  <feed lines="1" />
</receipt>
```

`receipt` akzeptiert `cut="partial"`, `"full"` oder `"none"`. `text` akzeptiert `align="left|center|right"`, `size="1"` bis `"8"`, `bold="true|false"` und `underline="true|false"`. `logo` druckt eine bereits im Drucker gespeicherte zweistellige ASCII-ID mit `scale="1x1|1x2|2x1|2x2"` und optionaler Ausrichtung. `feed` schiebt 1–10 Zeilen vor. Die Größe ist jeweils Breite und Höhe; normale Zeilenumbrüche innerhalb eines Textblocks werden gedruckt. Es ist kein allgemeines HTML/CSS.

`qr` enthält den QR-Code-Inhalt (höchstens 500 UTF-8-Bytes) und unterstützt `align`, `size="1"` bis `"16"` und Fehlerkorrektur `ec="L|M|Q|H"`; Standard: zentriert, Größe 6 und M. `barcode` druckt Code 128 mit bis zu 80 druckbaren ASCII-Zeichen; Attribute sind `align`, `width="2"` bis `"6"` und `height="1"` bis `"255"` (Standard: zentriert, 2 und 80). Führende und abschließende Leerzeichen im Code-Inhalt werden entfernt. Lange oder groß skalierte Codes passen möglicherweise nicht auf die Papierbreite; die erfolgreiche Übertragung bestätigt keinen lesbaren Ausdruck.

Text unterstützt ASCII, deutsche Umlaute, ß, € und Zeilenumbrüche. XML-Sonderzeichen müssen maskiert werden (z. B. `&amp;` für `&`); dynamische Werte müssen vor dem Einfügen ebenfalls XML-maskiert werden. Höchstens 60 Blöcke, 2000 Textzeichen, 6000 Zeichen Syntax und 12000 UTF-8-Bytes im übertragenen Bon sind erlaubt. Ein nicht vorhandenes Logo kann vom ESP nicht erkannt werden: „erfolgreich gesendet“ bestätigt nur die Übertragung an den Drucker.

Andere Controller können denselben Parser verwenden und den Auftrag über die vorhandene Warteschlange zustellen:

```js
const { createReceiptPrinterPayload } = require('../services/receiptPrinterJobs');
const printerSocket = require('../services/receiptPrinterSocket');
const job = createReceiptPrinterPayload('receipt', { markup: '<receipt><text>Hallo</text></receipt>' });
await mongoose.model('ReceiptPrinterJob').create(job);
printerSocket.dispatch();
```

Das Markup wird serverseitig geprüft und als versioniertes Protokoll aus Text-, Logo-, Vorschub-, QR- und Barcode-Blöcken übertragen. Bons mit QR- oder Barcode-Blöcken verwenden Protokollversion 2 und benötigen die passende ESP-Firmware.

Es ist keine Serverkonfiguration nötig: Auf der Seite erzeugt ein Administrator per Button einen Geräte-Schlüssel (wird nur einmal angezeigt, in der Datenbank liegt nur der Hash). Dieser Schlüssel wird in die lokale ESP32-Datei `include/receipt_printer_config.h` eingetragen. Die Firmware-Konfiguration und WLAN-/Serverhinweise stehen in der README des ESP32-Projekts. Für HTTPS muss dort auch das CA-Zertifikat des Servers hinterlegt werden. Eine HTTP-Adresse sollte nur zum lokalen Test im vertrauenswürdigen WLAN verwendet werden.

## 💻 Technical Overview

### Deployment
- Lightweight setup
- Flexible hosting options
- Minimal system requirements

### Architecture
- Modern web technologies
- Responsive design principles
- Real-time data synchronization

## 🐳 Installation mit Docker (empfohlen)

Voraussetzung: Docker mit Compose-Plugin.

```bash
./install.sh https://deine-domain.de   # lokal zum Testen: ./install.sh
```

Das Skript legt beim ersten Lauf eine `.env` mit zufälligem `JWT_SECRET` und `ADMIN_PASSWORD` an
(eigenes Passwort vorgeben: `ADMIN_PASSWORD='dein-passwort' ./install.sh https://deine-domain.de`),
baut das App-Image und startet App, MongoDB und Caddy (Reverse-Proxy, holt bei einer
`https://`-Adresse selbst ein Let's-Encrypt-Zertifikat; dafür müssen die Ports 80 und 443 erreichbar sein).
Erster Login: `admin` mit dem `ADMIN_PASSWORD` aus `.env`. Das Passwort gilt nur beim Anlegen des Admins;
später wird es in der Benutzerliste geändert, nicht über die `.env`.

- Update: `git pull && ./install.sh`
- Logs: `docker compose logs -f app`
- Stoppen: `docker compose down` (Daten bleiben in den Volumes erhalten)
- Bestehende Daten übernehmen: Backup-Archiv nach `/app/backup/archive` kopieren
  (`docker compose cp <datei>.gz app:/app/backup/archive/`) und in den Einstellungen wiederherstellen.

## 🔧 Installation ohne Docker


```bash
npm init
npm install
```
Install mongo DB Tools:
https://www.mongodb.com/docs/database-tools/installation/installation-windows/

## 🚀 Getting Started

The application can be started with various command line arguments to configure the server:

```bash
node index.js [arguments]
```

### Available Arguments:
- `--port <number>`: Sets the main application port (default: 3000 for HTTP, 2443 for HTTPS)
- `--socket-port <number>`: Sets the WebSocket server port (default: 2053)
- `--https`: Enables HTTPS mode and uses budescharfeseck.de as hostname (default: HTTP with localhost)

uses MonoDB with Database "TournamentDB" and collections "games" "teams" "mainsettings"

Requires `keytokens.yaml` with `jwtSecretkey: <secret>` in the same folder as index.js (or the environment variable `JWT_SECRET`).

On first start an `admin` user is created; the password is `ADMIN_PASSWORD` if set, otherwise a random one printed once in the log.