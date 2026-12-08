# IPT | PDF-Stempel

Ein schlanker, 100 % clientseitiger Browser-Stempel für PDF-Dokumente – optimiert für das Hosting über **GitHub Pages** ohne Backend-Server und ohne externe CDN-Abhängigkeiten.

Alle PDF-Dateien werden ausschliesslich lokal im Arbeitsspeicher des Browsers verarbeitet. Sensible Dokumente verlassen zu keinem Zeitpunkt den Rechner der Benutzerin oder des Benutzers.

---

## Funktionsumfang

* **Vordefinierte Stempelvorlagen (`presets.json`):** Zentral im Repository gepflegte Vorlagen in fester Reihenfolge (*Kontonummer*, *Zur Zahlung geben*, *Freigegeben*).
* **Dynamische Eingabefelder:** Je nach gewähltem Stempel werden automatisch die passenden Eingabefelder eingeblendet (z. B. `Kontonummer` als Textfeld oder `Datum` + `Visum`).
* **Datumsformatierung (`DD.MM.YYYY`):** Datumsfelder werden automatisch mit dem aktuellen Tagesdatum vorbelegt, lassen sich frei vor- oder zurückdatieren und werden im Schweizer Format (`TT.MM.JJJJ`) in den Stempel übernommen.
* **Fettschrift-Auszeichnung (`**Text**`):** Textabschnitte in doppelten Sternchen werden sowohl in der Live-Vorschau als auch im generierten PDF fett dargestellt.
* **Mehrfachstempel & Seitenwahl:** Über **+ Stempel übernehmen** lassen sich beliebig viele Stempel auf einer oder mehreren Seiten positionieren, einzeln wieder entfernen (`×`) und anschliessend gesammelt als Vektorgrafik in das PDF schreiben.
* **Drag-and-Drop:** PDFs können per Dateiauswahl oder direkt per Drag-and-Drop auf die Arbeitsfläche geladen werden.

---

## Projektstruktur

```text
pdf-stamper/
├── index.html             # Hauptseite (Semantisches HTML & IPT-Header)
├── styles.css             # Styling im IPT-Design & Layout für Mehrfachstempel
├── presets.json           # Zentrale Stempel-Vorlagen und Felddefinitionen
├── README.md              # Projektdokumentation
├── js/
│   ├── app.js             # UI-Logik, dynamische Formularfelder, Drag-and-Drop
│   └── pdf-engine.js      # PDF.js-Rendering & pdf-lib Vektor-Export
└── lib/                   # Selbst gehostete Open-Source-Bibliotheken
    ├── pdf-lib.min.js     # v1.17.1 – Erzeugen und Bearbeiten von PDF-Vektoren
    ├── pdf.min.mjs        # v6.5.438 – PDF-Parser und Canvas-Renderer
    └── pdf.worker.min.mjs # v6.5.438 – Web Worker für performantes Rendering
```

---

## Stempelvorlagen anpassen (`presets.json`)

Neue oder geänderte Vorlagen werden direkt in `presets.json` gepflegt. Die Reihenfolge im JSON-Array entspricht der Reihenfolge im Dropdown-Menü.

### Aufbau eines Eintrags

```json
{
  "id": "freigegeben",
  "name": "Freigegeben",
  "color": "#dc2626",
  "fields": [
    {
      "key": "datum",
      "label": "Datum",
      "type": "date",
      "default": "TODAY"
    },
    {
      "key": "visum",
      "label": "Visum",
      "type": "text",
      "placeholder": "Kürzel"
    }
  ],
  "template": "**Freigegeben**\nDatum: {{datum}} | Visum: {{visum}}"
}
```

### Unterstützte Eigenschaften

| Eigenschaft | Beschreibung |
| :--- | :--- |
| `id` | Eindeutiger technischer Bezeichner der Vorlage. |
| `name` | Anzeigename im Dropdown-Menü. |
| `color` | Rahmen- und Textfarbe als Hex-Wert (z. B. `#1d4ed8`, `#15803d`, `#dc2626`). |
| `fields` | Liste der dynamischen Eingabefelder (`key`, `label`, `type`: `"text"` oder `"date"`, optional `default`: `"TODAY"` oder Festwert, optional `placeholder`). |
| `template` | Stempeltext mit Platzhaltern `{{key}}`. Zeilenumbrüche via `\n`, Fettschrift via `**Text**`. |

---

## Lokale Entwicklung & Testing

Da die Anwendung native ES-Module (`<script type="module">`) und einen Web Worker (`pdf.worker.min.mjs`) lädt, blockieren Browser das direkte Öffnen über `file://` aus Sicherheitsgründen (CORS). Starte lokal einen einfachen HTTP-Server im Projektverzeichnis:

```bash
# Variante 1: Python
python3 -m http.server 8080

# Variante 2: Node.js
npx serve .
```

Anschliessend im Browser `http://localhost:8080` öffnen.

---

## Deployment auf GitHub Pages

1. Alle Dateien inklusive des Ordners `lib/` in das GitHub-Repository pushen.
2. Im Repository unter **Settings → Pages** bei **Source** die Option **Deploy from a branch** wählen.
3. Den Branch `main` und den Ordner `/ (root)` auswählen und speichern.
4. Die Anwendung ist kurz darauf über HTTPS unter `https://<organisation-oder-user>.github.io/<repository-name>/` erreichbar.

---

## Verwendete Bibliotheken

* **[PDF.js](https://mozilla.github.io/pdf.js/) (`v6.5.438`):** Rendering der PDF-Seiten auf ein HTML5-`<canvas>` im Browser (Apache-2.0-Lizenz).
* **[pdf-lib](https://pdf-lib.js.org/) (`v1.17.1`):** Einfügen von Rahmen und eingebetteten Vektorschriften (`Helvetica` / `Helvetica-Bold`) direkt in die bestehende PDF-Datei (MIT-Lizenz).

---

## Geplante Erweiterungen (Roadmap)

* **Google Drive Integration:** Direktes Öffnen von PDFs aus Google Drive (*Öffnen mit → PDF-Stempel*) über die Google Drive API (`drive.file` Scope) und Zurückspeichern als neue Dateiversion (`PATCH` auf die bestehende File-ID unter Beibehaltung des Versionsverlaufs).
* **Google Authentifizierung:** Login per Google notwendig um die Seite überhaupt öffnen zu können.
