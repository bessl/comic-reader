# Comic Reader (PWA)

Offline-Leser für **CBR** (RAR4 & RAR5) und **CBZ** (ZIP) Comics, als installierbare PWA für Android.
Kein Build-Schritt – reine statische Dateien.

## Funktionen
- Bibliothek mit Covern, Lesefortschritt („Seite 7 / 24“, „Gelesen ✓“), Comics bleiben offline gespeichert (IndexedDB)
- Wischen, Tippzonen (links/rechts), Doppeltipp-Zoom, Pinch-Zoom, Verschieben; über den Rand ziehen blättert weiter
- Einpassen: ganze Seite oder Breite · Manga-Modus (rechts → links) · Hintergrund schwarz/grau/weiß
- Seitenslider, Bildschirm bleibt beim Lesen an (Wake Lock), Vollbild
- Android: „Teilen → Comics“ aus Dateimanager/Downloads importiert die Datei (Web Share Target)
- Lange tippen auf ein Comic: „Von vorne lesen“ / „Löschen“
- Entpacken im Web Worker; RAR über `vendor/unrar` (unrar per WebAssembly, [node-unrar-js](https://github.com/YuJianrong/node-unrar.js) 2.0.2, MIT)

Nicht unterstützt: CB7/CBT, passwortgeschützte Archive.

## Lokal starten
```bash
python3 -m http.server 8765
```
Dann http://localhost:8765 öffnen. `tools/make_test_comics.py testdata` erzeugt Test-Comics.

## Aufs Android-Handy
Service Worker und Installation brauchen **HTTPS** (oder localhost). Ordner auf einen beliebigen
statischen Host legen (GitHub Pages, Netlify, Cloudflare Pages …), in Chrome öffnen → Menü →
**App installieren**. Nach dem Installieren erscheint „Comics“ auch im Teilen-Menü.

Zum Testen per USB ohne Hosting: Handy anschließen, in Chrome am Mac `chrome://inspect` →
Port-Forwarding `8765 → localhost:8765`, dann am Handy `http://localhost:8765` öffnen.

Nach Änderungen an Dateien `VERSION` in `sw.js` hochzählen, damit installierte Apps aktualisieren.
