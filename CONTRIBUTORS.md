# Współtwórcy

Dziękujemy wszystkim, którzy przyczynili się do rozwoju OSINT-IG.

## giitowaty

Autor i opiekun projektu — pierwotne narzędzie (analiza profilu, mapa powiązań),
backend-proxy w Node, słownik imion oparty o rejestr PESEL, rozszerzenie
przeglądarki i launchery.

## Eryk Kunasz

Architektura **v2** — przebudowa projektu z prostego frontu w vanilla JS na
pełnoprawną aplikację web + desktop (commit `e42cb54`, 2026-10-13: *feat: add v2
web and desktop application*, 167 plików, +21 949 / −2 132).

Wkład obejmuje:

- **Nowy interfejs w React + TypeScript + Vite + shadcn/ui** (styl „Sera"):
  10 widoków (Przegląd, Treści, Odbiorcy, Aktywność, Sieć, Wpływ, Porównanie,
  Sesja, Narzędzia, ekran powitalny), komponenty własne (graf na canvasie,
  wykres bąbelkowy, mapa publikacji, paleta poleceń, panel błędów, kolejka,
  notatki) oraz pełny zestaw komponentów shadcn/ui. Tryb jasny/ciemny,
  typografia Playfair Display + Noto Sans.
- **Modularyzacja backendu Node** — rozbicie monolitu na moduły:
  `instagram.js`, `web-profile.js`, `cookies.js`, `normalize.js`, `errors.js`,
  `trace.js`, `extension-bridge.js` wraz z testami (`*.check.cjs`).
- **Aplikacja desktopowa (Tauri 2 / Rust)** — `src-tauri/`: ten sam interfejs
  jako program natywny, z silnikiem Node uruchamianym jako sidecar; instalatory
  MSI/NSIS.
- **Tooling i build** — `scripts/dev.mjs` (API + Vite jednym poleceniem),
  `build-sidecar.mjs` (Node SEA), `build-exe.mjs`, `make-icon.mjs`, konfiguracja
  ESLint + Prettier + TypeScript, `components.json` oraz specyfikacja produktu
  `PRODUCT.md`.
