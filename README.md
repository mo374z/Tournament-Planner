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
Unter **Einstellungen → Sounds → Sounds für Kasse** kann für neue Küchenbestellungen eine MP3-Datei hochgeladen, heruntergeladen, entfernt und der Ton aktiviert oder deaktiviert werden. Ohne Datei oder bei deaktiviertem Ton bleibt das Display stumm. Auf dem Küchendisplay kann der Ton mit **Ton aktivieren / testen** freigegeben und geprüft werden, bevor Bestellungen eintreffen.

### Receipt-Printer-Test mit ESP32

Unter **Receipt-Printer-Test** können Administratoren Text-, QR-Code- und Barcode-Aufträge anlegen. Der ESP32 empfängt sie über eine ausgehende Socket.IO-Verbindung; dafür muss kein Port zum ESP32 freigegeben werden. Unbestätigte Aufträge werden bei Verbindungsverlust oder Serverneustart als „Ergebnis unklar“ angezeigt und nicht automatisch erneut gedruckt.

Mit **Druckverlauf leeren** können Administratoren abgeschlossene und fehlgeschlagene Aufträge löschen. Wartende, laufende und unklare Aufträge bleiben erhalten.

#### Bon-Syntax

Auf der Testseite können Bons als XML-artige Syntax eingegeben werden:

```xml
<receipt cut="partial">
  <text align="center" size="2" bold="true">Budeturnier</text>
  <text>Willkommen &amp; viel Spaß!</text>
  <logo id="##" scale="1x1" align="center" />
  <feed lines="1" />
</receipt>
```

`receipt` akzeptiert `cut="partial"`, `"full"` oder `"none"`. `text` akzeptiert `align="left|center|right"`, `size="1"` bis `"8"`, `bold="true|false"` und `underline="true|false"`. `logo` druckt eine bereits im Drucker gespeicherte zweistellige ASCII-ID mit `scale="1x1|1x2|2x1|2x2"` und optionaler Ausrichtung. `feed` schiebt 1–10 Zeilen vor. Die Größe ist jeweils Breite und Höhe; normale Zeilenumbrüche innerhalb eines Textblocks werden gedruckt. Es ist kein allgemeines HTML/CSS.

Text unterstützt ASCII, deutsche Umlaute, ß, € und Zeilenumbrüche. XML-Sonderzeichen müssen maskiert werden (z. B. `&amp;` für `&`); dynamische Werte müssen vor dem Einfügen ebenfalls XML-maskiert werden. Höchstens 60 Blöcke, 2000 Textzeichen und 6000 Zeichen Syntax sind erlaubt. Ein nicht vorhandenes Logo kann vom ESP nicht erkannt werden: „erfolgreich gesendet“ bestätigt nur die Übertragung an den Drucker.

Andere Controller können denselben Parser verwenden und den Auftrag über die vorhandene Warteschlange zustellen:

```js
const { createReceiptPrinterPayload } = require('../services/receiptPrinterJobs');
const printerSocket = require('../services/receiptPrinterSocket');
const job = createReceiptPrinterPayload('receipt', { markup: '<receipt><text>Hallo</text></receipt>' });
await mongoose.model('ReceiptPrinterJob').create(job);
printerSocket.dispatch();
```

Das Markup wird serverseitig geprüft und als versioniertes Protokoll aus Text-, Logo- und Vorschubblöcken übertragen. Dafür muss die passende ESP-Firmware installiert sein.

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