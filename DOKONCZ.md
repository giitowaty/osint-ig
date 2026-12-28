# Dokończenie: osint-ig
Gotowe znaczy:
- `npm install && npm test && npx tsc -b && npx eslint . && npx vite build` przechodzi na świeżym klonie
- żaden widok nie zgłasza błędu w konsoli ani nie wychodzi poza ekran telefonu
- `npm run test:live` na prawdziwej sesji kończy się „DZIAŁA GIT ✅”

## Zadania
- [x] 1. Projekt uruchamia się od zera | sprawdzenie: świeży klon, komendy jak w CI
- [x] 2. Przejście po 12 widokach (komputer i telefon) na atrapie Instagrama | sprawdzenie: Playwright
- [x] 3. Firefox: profil także w `~/.config/mozilla` | sprawdzenie: `node --test api/firefox.check.cjs`
- [x] 4. `test:live`: licznik, zapasowo Firefox, raport w schowku | sprawdzenie: 5 scenariuszy na atrapie
- [ ] 5. `npm run test:live` na prawdziwej sesji (tylko na komputerze użytkownika)
- [x] 6. Przycisk „Zaloguj się”: okno Chrome/Edge zamiast rozszerzenia i kopiowania ciasteczek | sprawdzenie: `node --test api/login-window.check.cjs`

## Dziennik
- 2026-12-26: zadania 1–4. „Zmiany obserwujących”, „Baza znajomych” i „Emulator” były ucięte na telefonie; niepełny zapis konta wywracał widok „Sesja IG”.

- 2026-12-26: `test:live` zamierał po kliknięciu w okno cmd i odrzucał rozszerzenie; odbiór sesji działa teraz w osobnym wątku (sprawdzone prawdziwym rozszerzeniem w Chromium, Instagram podstawiony).

- 2026-12-28: wszystkie próby testu na żywo utykały na podłączeniu konta, stąd zadanie 6. `test:live` sam otwiera okno logowania i nie korzysta już ze starego serwera na porcie 8000.

## Nieprzetestowane
- Logowanie na prawdziwym Instagramie w nowym oknie: sama strona logowania się otwiera, reszta sprawdzona na podstawionej stronie
- Prawdziwy Instagram z sesją, prawdziwy emulator Androida, Ollama i whisper, aplikacja desktopowa (Tauri)
- Ścieżka `~/.config/mozilla`: sprawdzona na profilu testowym, nie na prawdziwym Firefoksie
