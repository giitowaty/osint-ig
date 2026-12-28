# OSINT-IG — analiza profili Instagram i mapa powiązań

Narzędzie badawcze do analizy publicznych profili Instagram i powiązań między
kontami. Działa jako **aplikacja web** (Vite + React + TypeScript + shadcn/ui,
styl Sera) oraz **aplikacja desktop** (Tauri 2) z wbudowanym silnikiem. Dane
pobiera lokalny **backend w Node bez zależności runtime**, który obchodzi CORS,
dokłada nagłówki wymagane przez Instagram i strumieniuje postęp na żywo.

## Emulator · rolki znajomych (zakładka *Sieć → Emulator · rolki znajomych*, `#/emulator`)

Automat na emulatorze Androida (albo telefonie przez USB): w aplikacji Instagram, na koncie, na które **sam się
logujesz w oknie emulatora**, przewija **Rolki → Znajomi** i zapisuje to, co IG pokazuje nad rolką — kto ze
znajomych ją **polubił / udostępnił / skomentował** — razem z autorem, opisem, **linkiem** i zrzutem ekranu.

- Sterowanie przez `adb` (`uiautomator dump` do czytania ekranu, `input swipe` do przewijania), bez dodatkowych
  bibliotek. adb szukane w `OSINT_ADB`, PATH, `ANDROID_HOME` i domyślnym katalogu SDK; lista AVD i ich start z UI.
- Każda rolka „oglądana” losowy czas (domyślnie 4–11 s), przewijanie z losowym ruchem palca.
- Link: *Udostępnij → Kopiuj link* i odczyt schowka komputera (emulator domyślnie go synchronizuje). Gdy się nie
  uda — przycisk **Uzupełnij linki** (sesja IG: szuka rolki wśród rolek autora po opisie, `/api/reels/user`) albo wklejenie ręczne.
- Program niczego nie lajkuje ani nie obserwuje; przerywa, gdy Instagram nie jest na pierwszym planie.
- Wyniki: wg znajomego i wg rolki, eksport CSV/JSON; zapis w `~/.osint-ig/emulator/` (`OSINT_DATA_DIR`).
- **„Co program widzi na ekranie?”** — zrzut tekstów z ekranu + wynik parsera; gdy IG zmieni wygląd/teksty,
  tu widać, co trzeba dopasować (`api/android.js`: `parseSocial`, `parseScreen`).
- **Harmonogram**: przegląd co N minut (rozrzut ±15%), tylko w wybranych godzinach, z dziennym limitem rolek;
  gdy nic nie jest podłączone — sam uruchamia wybrany emulator (AVD), czeka na system i po przeglądzie go zamyka.
  Ustawienia i historia w `~/.osint-ig/emulator/schedule.json`; działa, dopóki działa OSINT-IG.
- **Oś czasu**: polubienia dzień po dniu dla wszystkich lub jednej osoby, wykres 30 dni, mapa dzień × godzina.
  Czas polubienia to przedział „po poprzednim przeglądzie, przed tym” — im częstszy harmonogram, tym dokładniej;
  licznik ×N = w ilu przeglądach widziano to samo polubienie.
- **Imiona → nicki**: słownik z listy obserwowanych konta sesji (z `full_name`): dokładne imię i nazwisko (bez
  polskich znaków), samo imię gdy jednoznaczne; niejednoznaczne przypisujesz ręcznie (podpowiedzi kandydatów).
  Wyniki grupują się po nicku, więc „Ola Nowak” i „ola_n” to ta sama osoba.
- **Komentarze znajomych**: przy rolce, którą ruszył znajomy, program otwiera komentarze, przewija je (1–6 ekranów)
  i zapisuje komentarze znajomych (osoby z tej rolki + słownik obserwowanych) z przybliżoną godziną („2 godz.” → ≈).
  **Uzupełnij komentarze** pobiera je z sesji IG dla rolek z linkiem — z dokładną godziną.
- Każdy wiersz wyników: **godzina · kto · co zrobił · rolka @autor · link · przedział polubienia · komentarz (godzina, treść)**,
  np. „19:46 Ola Nowak (@ola_n) polubił(a) rolkę @autor1 … · komentarz 19:32: „Super, gdzie to jest?””.
- Endpointy: `/api/emu/status|start|stop|results|clear|link|diagnose|screen|shot|launch`,
  `/api/emu/schedule[/save|/run]`, `/api/emu/directory[/fetch|/alias|/clear]`, `/api/emu/comments[/fetch]`.

## Baza znajomych (zakładka *Sieć → Baza znajomych*, `#/people`)

Panel wszystkich kont, o których moduł emulatora coś zebrał. Po lewej lista (szukaj po nicku/imieniu, sortuj:
ostatnio aktywni / najwięcej interakcji / alfabetycznie, filtr: z komentarzami / bez nicku; opcjonalnie też
obserwowani bez aktywności). Po prawej karta osoby: nick, imię i nazwisko, liczby (polubienia, komentarze,
udostępnienia, rolki, autorzy, pierwsza/ostatnia aktywność), **czyje rolki lubi najczęściej**, mapa aktywności
dzień × godzina, **wszystkie komentarze** (treść, godzina, link do rolki) i pełna historia; przyciski: profil IG,
analiza profilu w OSINT-IG, CSV tej osoby. Kliknięcie nicku w zakładce Emulator otwiera jego kartę.

## Zmiany obserwujących (zakładka *Sieć → Zmiany obserwujących*, `#/watch`)

Ile osób **przybyło i ubyło** od ostatniego sprawdzenia profilu — i kto to jest (nick, imię i nazwisko, link, przycisk
analizy). Wpisz konto, wybierz obserwujących i/lub obserwowanych oraz limit (300 / 1000 / 2000) i kliknij
**Sprawdź i zapisz raport** (potrzebna sesja IG).

- **Bez bazy danych**: każde sprawdzenie zapisuje raport w `~/.osint-ig/raporty/<konto>/` — `obserwujacy-<konto>-<data>.pdf`
  do czytania i `.html` (ten sam raport z zaszytą listą kont). Następne sprawdzenie czyta najnowszy raport i liczy różnicę.
  Raporty można kopiować, archiwizować i usuwać jak zwykłe pliki; w zakładce da się też porównać **dowolne dwa** raporty.
- PDF tworzy zainstalowana przeglądarka (Edge na Windows, Chrome/Chromium/Brave; inną wskażesz w `OSINT_BROWSER`).
  Bez niej powstaje tylko raport HTML (można go wydrukować do PDF).
- Instagram podaje listy od najnowszych: przy limicie **nowe osoby są pewne**, a „ubyło” liczone jest tylko w porównanym
  zakresie (oznaczone gwiazdką). Raport pokazuje też zmianę licznika na profilu i oznacza konta obserwujące się nawzajem.
- Endpointy: `/api/watch/check?username=&lists=followers,following&limit=` (sesja w `x-ig-cookies`), `/api/watch/reports[?username=]`,
  `/api/watch/compare?a=&b=`, `/api/watch/file?name=`, `/api/watch/delete?name=`.

### Automatyczne sprawdzanie

Panel **Automatyczne sprawdzanie** w tej samej zakładce. Program sam sprawdza wybrane konta i daje znać, gdy ktoś przybył
albo ubył.

**Ustawienia:**
- Każde konto ma własny odstęp: co 6 h, co 12 h, codziennie, co 3 dni albo co tydzień.
- Do wyboru listy (obserwujący i/lub obserwowani) i limit kont.
- Nowe konto bez raportu jest sprawdzane od razu; jego pierwszy raport to punkt odniesienia.
- Ręczne sprawdzenie też się liczy: następne automatyczne będzie dopiero po odstępie.

**Powiadomienia:**
- Gdy są zmiany, program pokazuje komunikat w programie i licznik przy *Zmiany obserwujących*.
- Do tego powiadomienie systemowe, jeśli je włączysz (przeglądarka zapyta o zgodę).
- Kliknięcie powiadomienia otwiera listę osób, które przybyły i ubyły.
- Każde sprawdzenie zapisuje zwykły raport PDF/HTML.

**Działanie, gdy program jest otwarty:**
- Sesja IG jest tylko w przeglądarce, a serwer jej nie przechowuje, więc harmonogram działa, gdy karta albo aplikacja jest otwarta.
- Po otwarciu program nadrabia zaległe sprawdzenia.
- Przy kilku otwartych kartach sprawdza tylko jedna.

**Ochrona konta:**
- Sprawdzenia idą jedno po drugim, z kilkuminutową, losową przerwą.
- Każde liczy się do dziennego limitu operacji na konto.
- Po nieudanej próbie konto czeka coraz dłużej: 30 min, 1 h, 2 h, 4 h, potem co 8 h.

**Wstrzymanie całego harmonogramu:**
- **Limit Instagrama:** wstrzymanie na co najmniej 6 h.
- **Checkpoint:** wstrzymanie na 24 h albo do kliknięcia *Wznów*.
- **Wygasła sesja:** wznawia się samo po ponownym połączeniu konta.
- **Wyczerpany dzienny limit:** wstrzymanie do północy.
- Ustawienia są w `localStorage` (klucz `osint-ig-watch-auto`), bez ciasteczek.

## Raport osoby (w *Bazie znajomych*)

Przycisk **Raport** w karcie osoby tworzy jeden samodzielny plik HTML (działa offline, klatki są w środku) albo otwiera
wydruk, z którego zapiszesz **PDF**. W raporcie: notatka analityka (opcjonalna), liczby i zakres dat, najczęstsze pory,
analiza AI (podsumowanie, zainteresowania, tematy z „lift”, tagi, marki i miejsca), grupy podobnych rolek, czyje rolki
najczęściej, mapa dzień × godzina, wszystkie komentarze, pełna historia z miniaturami i linkami oraz źródła i ograniczenia
danych. Treść z Instagrama jest w raporcie zabezpieczona (bez wykonywalnego HTML-a ani linków innych niż http/https).

## Wyszukiwarka komentarzy (w *Bazie znajomych*)

**Szukaj w komentarzach** przeszukuje wszystkie zebrane komentarze znajomych (opcjonalnie też opisy, transkrypcje i streszczenia
rolek). Bez znaczenia wielkość liter i polskie znaki; kilka słów = wszystkie muszą wystąpić, `"fraza"` = dokładnie, `-słowo` = wyklucz.
Filtr osoby i okresu, podświetlenie trafień, kliknięcie nicku otwiera kartę osoby, eksport wyników do CSV.

## Analiza AI śladu osoby (w *Bazie znajomych*)

Po zatrzymaniu przeglądania najedź na osobę na liście → **Analizuj AI**. Program najpierw pokazuje **szacowany czas**
(ile rolek, ile wideo do pobrania, ile transkrypcji, jakim silnikiem), a po **Start** dla każdej rolki z jej śladu:

1. pobiera dane rolki przez sesję IG (pełny opis, muzyka, lokalizacja, opis obrazu od IG, data publikacji) — tylko rolki z linkiem,
2. pobiera wideo w najniższej jakości i wycina `ffmpeg`-iem kilka klatek (domyślnie 4) oraz dźwięk,
3. robi **transkrypcję mowy** (whisper.cpp / openai-whisper, lokalnie),
4. czyta **napisy z klatek** (OCR: `tesseract` z polskim; bez niego tekst z klatek przepisuje model z obrazem),
5. lokalny model w **Ollama** (obraz + tekst) zwraca tematy z ustalonej listy, tagi, rodzaj rolki, streszczenie, **marki i logo**,
   **miejsca** (lokalizacja autora zawsze jako pierwsza), główne **obiekty** na klatkach i pewność,
6. liczy **wektor treści** modelem embeddingów (`nomic-embed-text` w Ollama) — do grupowania podobnych rolek,
7. na końcu model pisze krótkie podsumowanie zainteresowań osoby.

W karcie osoby: podsumowanie, rozkład tematów (komentarz waży 2×, polubienie 1×) z oznaczeniem tematów, które pojawiają się
u niej częściej niż średnio w bazie (np. „2.4×”), najczęstsze tagi, **marki i miejsca** (ważone aktywnością), **grupy podobnych
rolek** i lista przeanalizowanych rolek z klatkami, tekstem z klatek i transkrypcją.

**Grupy podobnych rolek** (w karcie osoby i przyciskiem *Grupy rolek* dla całej bazy): rolki o tym samym — miejscu, marce,
rodzaju treści — są łączone w grupy (aglomeracyjnie, średnie połączenie). Z modelem embeddingów grupuje po znaczeniu (rolki
o tym samym, nawet opisane innymi słowami); bez niego po tagach, markach, miejscach, obiektach i słowach (TF-IDF). Wektory
dla rolek przeanalizowanych wcześniej dolicza się same przy pierwszym otwarciu grup. W widoku całej bazy przy każdej grupie
widać, którzy znajomi mieli z nią kontakt. Grupy opisują treść, nie ludzi.

- **Instalacja jednym poleceniem** (Ollama, ffmpeg, whisper.cpp, model mowy, model AI dobrany do komputera, Tesseract z polskim
  i `nomic-embed-text`; ścieżki zapisane w ustawieniach):
  Windows: `powershell -ExecutionPolicy Bypass -File scripts\install-ai.ps1`, macOS/Linux: `bash scripts/install-ai.sh`. Potem uruchom OSINT-IG ponownie.
- **Lekko**: nic nie jest wymagane. Bez Ollamy działa klasyfikator słów kluczowych, bez ffmpeg — miniatura/zrzut, bez whispera — bez mowy.
  Przycisk **Silnik AI** pokazuje sprzęt, dobiera model (`gemma3:4b` na zwykłym komputerze, `qwen2.5vl:7b` przy karcie z ≥8 GB,
  `gemma3:1b` przy małej ilości RAM) i pozwala pobrać go jednym kliknięciem (oraz model whisper `ggml-base.bin`).
- **Instrukcje modelu i presety** (*Baza znajomych → Instrukcje AI*): edytowalne wskazówki dla analizy rolki i dla podsumowania osoby,
  przykłady odpowiedzi (wł./wył.), włączanie/wyłączanie tematów i własne tematy ze słowami kluczowymi. Wbudowane presety:
  *Domyślny*, *Szybki (słabszy komputer)*, *Szczegółowy*, *Marki i produkty*, *Miejsca i podróże*; własne presety można zapisać,
  nadpisać, usunąć oraz wyeksportować/zaimportować jako plik JSON. Stałe (nieedytowalne) są: rola i format JSON oraz zasady
  nadrzędne doklejane zawsze na końcu. Podgląd pokazuje dokładnie to, co dostaje model.
- Każda rolka jest analizowana raz (pamięć w bazie `~/.osint-ig/osint.db`); wideo i audio są kasowane po analizie, zostają małe klatki JPG.
- Szacunek czasu uczy się z pomiarów na tym komputerze (`timings.json`). Analiza nie startuje, gdy emulator przewija rolki, a harmonogram czeka, aż analiza się skończy.
- Lista tematów opisuje treść rolek; model ma zakaz wnioskowania o cechach wrażliwych osób (poglądy, religia, zdrowie, orientacja, pochodzenie).
  Zakładka Znajomi to próbka polubień — profil jest wskazówką, nie pełnym obrazem.
- Endpointy: `/api/ai/status`, `/api/ai/config/save`, `/api/ai/estimate?person=`, `/api/ai/start?person=&label=` (sesja opcjonalnie w `x-ig-cookies`),
  `/api/ai/stop`, `/api/ai/results`, `/api/ai/prompts`, `/api/ai/presets`, `/api/ai/preset/apply|save|delete`, `/api/ai/pull?kind=ollama|whisper&name=`, `/api/ai/frame`, `/api/ai/forget`,
  `/api/ai/groups?person=` (pusty = cała baza), `/api/ai/similar?reelKey=`.

## Baza danych (SQLite)

Wyniki emulatora, komentarze, analizy AI, profile i wektory są w jednej bazie **SQLite** `~/.osint-ig/osint.db` — przez wbudowany
w Node moduł `node:sqlite` (Node ≥ 22.13), bez żadnych zależności. Zapis jest przyrostowy (jedna rolka, jeden wpis), więc baza
z dziesiątkami tysięcy wpisów nie jest przepisywana przy każdej zmianie.

- Przy pierwszym uruchomieniu stare pliki (`emulator/results.json`, `comments.json`, `ai/analyses.json`, `profiles.json`) są
  importowane, a potem przemianowane na `*.json.zaimportowano` (zostają jako kopia).
- Na starszym Node (albo z `OSINT_STORAGE=json`) program działa jak dawniej — na plikach JSON.
- **Kopie zapasowe**: automatycznie raz na dobę do `~/.osint-ig/kopie/` (zostaje 10 najnowszych) i przyciskiem w *Narzędzia → Baza danych*;
  tam też eksport wszystkiego do JSON i pobieranie kopii. Przywracanie: zamknij program, usuń `osint.db-wal` i `osint.db-shm`,
  podmień `osint.db` na kopię.
- Ustawienia (AI, harmonogram, słownik imion) zostają w małych plikach JSON.
- Endpointy: `/api/db/info`, `/api/db/backup`, `/api/db/export`, `/api/db/backup/file?name=`.

## Wideo-prezentacja

`bash scripts/demo-video/render.sh` nagrywa ~60-sekundowe demo (Playwright, 1920×1080, 30 kl./s, napisy w obrazie)
na danych pokazowych z `scripts/demo-video/data/` i zapisuje `demo-prezentacja.mp4` w katalogu projektu.
Wymaga `npm run build`, Playwright z Chromium i ffmpeg. Sceny, napisy i pauzy zmienia się w `scripts/demo-video/record.cjs`.

## Linki do rolek z sesji IG (backend)

`GET /api/reels/user?username=<nick>&limit=12` (ostatnie rolki profilu) i `GET /api/reels/likers?reel=<link|kod>`
(lista polubień rolki) — używane przez zakładkę *Emulator* do uzupełniania brakujących linków.

## Nowe w 0.6

- **Zaloguj się** — jeden przycisk otwiera okno Chrome albo Edge ze stroną Instagrama; po zalogowaniu program
  sam podłącza konto. Bez rozszerzenia i bez kopiowania ciasteczek. Szczegóły: *Podłączenie konta Instagram*.
- `npm run test:live` też otwiera to okno, a gdy na porcie 8000 działa inna wersja programu, uruchamia obok własną.

## Nowe w 0.5

- **Sesja zapisywana lokalnie** (IndexedDB): profile, listy, notatki i tagi wracają po odświeżeniu i restarcie.
  Import i eksport całej sesji w *Narzędziach*.
- **Kolejka wielu kont** (`Ctrl Shift K`): wklejasz listę, analiza idzie po kolei z pauzą (±30% rozrzutu),
  a przy limicie IG kolejka sama czeka i wznawia.
- **Ochrona przed limitem**: po odpowiedzi 429 serwer przez 60 s → 2 → 5 → 10 min nie pyta IG
  (każde kolejne zapytanie przedłuża blokadę). Stan i ręczne zdjęcie blokady w *Aktywności*.
- **Pamięć podręczna serwera** (15 min): ponowne otwarcie profilu nie pyta IG; *Odśwież* pobiera na nowo.
- **Porównanie profili**: metryki obok siebie, wykres zaangażowania, macierz wspólnych powiązań par.
- **Eksport sieci**: PNG, CSV (węzły + krawędzie), GEXF (Gephi), Cypher (Neo4j), JSON node-link.
- **Rytm publikacji**: mapa dzień tygodnia × godzina.
- **Notatki badawcze i tagi** przy każdym profilu (widoczne w sidebarze i porównaniu).

## Nowe w 0.4

- Przebudowa na React + shadcn/ui, układ na cały ekran z sidebarem i paletą poleceń (`Ctrl K`).
- **Podgląd na żywo** (`Ctrl J`): każdy krok zadania (zapytanie do IG, normalizacja, analiza) z czasem i wynikiem.
- **Szczegółowe błędy**: kod, etap, podpowiedź, odpowiedź IG (status, nagłówki, treść), przebieg zadania, kopiowanie diagnostyki.
- **Graf powiązań** na canvasie (fizyka na żywo, zoom, przeciąganie, inspektor) dla wszystkich profili w sesji.
- **Wpływ i centralność**: PageRank, pośredniość, stopień, wektor własny, ranking hubów i mostów (port z `social_analytics`).
- Desktop: Tauri + silnik Node jako sidecar (jeden plik SEA), instalatory MSI/NSIS.

## Funkcje (analiza profilu)

- **Statystyki**: obserwujący, obserwowani, posty, ratio (obs. ÷ obserwuje).
- **Analiza** — wnioski z danych: skala konta, interpretacja ratio, aktywność,
  orientacyjny zasięg na post, status (zweryfikowany / prywatny), bio/link.
- **Ostatnie posty** — siatka miniatur z typem (zdjęcie / wideo / karuzela)
  oraz liczbą lajków i komentarzy.
- **Podsumowanie treści** — rozkład formatów, **wskaźnik zaangażowania**
  (engagement = śr. (lajki + komentarze) ÷ obserwujący), średnie lajki,
  najczęstsze hashtagi.
- **Układ z boczną nawigacją** — wyniki podzielone na sekcje *Przegląd*
  (statystyki, analiza, klasyfikacja), *Treści* (posty, tematyka,
  zainteresowania) i *Odbiorcy* (wydźwięk komentarzy, płeć); treść w dwóch
  kolumnach dla czytelności. Na wąskich ekranach nawigacja przechodzi na górę,
  kolumny układają się jedna pod drugą; w PDF drukują się wszystkie sekcje.
- **Klasyfikacja konta** — archetyp (fotograf, muzyk, sportowiec, marka,
  influencer, osoba prywatna…) wnioskowany z **kategorii nadanej w IG** oraz
  sygnałów (zasięg, ratio, weryfikacja, dominująca tematyka), z uzasadnieniem.
- **Tematyka treści** — dominujące kategorie postów wykrywane z opisów,
  hashtagów i opisów zdjęć. Leksykon PL+EN obejmuje ~50 kategorii (m.in.
  podróże, jedzenie, kawa, moda, streetwear, uroda, wellness, fitness,
  bieganie, joga, rowery, sporty walki, piłka nożna, narty, wspinaczka, góry,
  natura, rośliny, zwierzęta, fotografia, sztuka, tatuaże, muzyka, taniec, film,
  książki, gry, tech/AI, krypto, nauka, historia, biznes, nieruchomości,
  wnętrza, DIY, rodzina, motoryzacja, motorsport, lotnictwo, żeglarstwo,
  religia, edukacja, anime, k-pop, imprezy, śluby, memy). Pokazywane są
  **tylko kategorie faktycznie obecne** na profilu — bez pustych pasków.
- **Zainteresowania** — ranking (słupki + udziały %) z tego, co konto publikuje
  i udostępnia: kategorie, konkretne hashtagi oraz **oznaczane/wzmiankowane
  konta** (partnerzy, współautorzy collab/regramów, @wzmianki), z kolorowym
  oznaczeniem rodzaju. *Relacje (stories) nie są dostępne z publicznego API bez
  logowania.*
- **Wydźwięk komentarzy** — sentyment (pozytywny / neutralny / negatywny) z
  próbki podglądowych komentarzy, na bazie leksykonu słów i emoji; z ogólnym
  tonem i przykładami.
- **Płeć odbiorców (szacunek)** — patrz niżej.
- **Sieć powiązań** (widok *Graf powiązań*) — jedna wspólna lista kont
  zasila dwa widoki przełączane jednym kliknięciem:
  - **Graf** — interaktywna mapa sieci (canvas, własna symulacja sił); krawędzie to
    oznaczenia/współautorstwo/@wzmianki oraz ręcznie wczytane listy
    obserwujących/obserwowanych z rozróżnieniem kierunku (niebieskie „obserwuje →”,
    zielone „obserwujący →”). Węzły można przeciągać.
  - **Bąbelki** — pakowane koła powiązanych kont; wielkość = liczba wystąpień.

  Konto wskazywane przez ≥2 profile jest w obu widokach wyróżnione jako
  **wspólne (pośrednie) powiązanie**. **Panel sterowania** nad widokiem pozwala
  jednym przyciskiem **pobrać listy obserwujących/obserwowanych wszystkich kont
  z sesji IG** (patrz niżej) albo wkleić/pobrać listę dla pojedynczego konta.
- **Auto-pobieranie listy przez sesję IG (opcjonalne)** — po podłączeniu konta
  (*Sesja IG* → **Zaloguj się**)
  przycisk „⤓ Pobierz z sesji IG” automatycznie zaciąga listę
  obserwujących/obserwowanych wybranego konta (backend `/api/list`, paginacja z
  opóźnieniami). Cookie trzymane jest **tylko w Twoim `localStorage`**
  (widok *Sesja IG*), wysyłane do backendu nagłówkiem `x-ig-cookies` wyłącznie na
  czas zapytania i **nigdzie nie zapisywane**. ⚠ To scraping przez zalogowaną
  sesję — przeciw ToS IG i **może skutkować blokadą konta**; panel wyświetla
  wyraźne ostrzeżenie, by **nie używać głównego konta**, tylko osobnego „do zadań
  specjalnych”. Po zapisaniu cookie aplikacja weryfikuje sesję (`/api/whoami`) i
  **pokazuje, z jakiego konta korzysta** („Zalogowano jako @…”). Hasło wpisujesz
  tylko na stronie Instagrama: program go nie widzi, dostaje samą sesję.
- **Zbieracz listy (bookmarklet)** — alternatywa bez podawania cookie do
  narzędzia: przeciągany bookmarklet (`src/lib/collector.ts`), który uruchamiasz **sam,
  we własnej przeglądarce**, na otwartej liście obserwujących: przewija ją,
  zbiera nazwy i kopiuje do schowka (nic nie trafia na serwer).
- **Rozszerzenie przeglądarki** (`extension/`, Chrome/Edge, Manifest V3) — działa
  bezpośrednio w Twojej **zalogowanej sesji IG**: pokazuje konto, pobiera listę
  obserwujących/obserwowanych dowolnego profilu i kopiuje do schowka, a także
  kopiuje `sessionid` jednym kliknięciem. Zapytania idą tylko z Twojej
  przeglądarki do IG — nic nie trafia na zewnętrzny serwer. Instalacja i uwagi:
  `extension/README.md`. ⚠ To scraping — nie używaj głównego konta.
- **Eksport** — kopiuj podsumowanie do schowka, pobierz JSON, drukuj do PDF.
- **Historia** — ostatnio analizowane profile (localStorage), szybkie ponowienie.
- **Tryb ręczny** — gdy pobranie zawiedzie, kafelki statystyk stają się
  edytowalne, a analiza przelicza się na żywo.

## Uruchomienie

Wymagany **Node ≥ 20**. Desktop wymaga dodatkowo **Rust** (rustup) i, na Windows, WebView2 (jest w Windows 11).

```bash
npm install            # jednorazowo
npm run dev            # serwer API :8000 + Vite :5173 (HMR) → http://127.0.0.1:5173
npm run serve          # produkcja web: build + serwer → http://localhost:8000
npm run desktop:dev    # aplikacja desktop w trybie deweloperskim
npm run desktop:build  # instalatory → src-tauri/target/release/bundle/{msi,nsis}
npm run build:exe      # pełny proces: testy + build + test .exe + release/ (lub dwuklik build-exe.bat)
npm test               # testy backendu (bez sieci) + vitest (graf, eksport)
npm run test:live      # test na żywo: prawdziwy Instagram z Twoją sesją, raport z analizą
```

Launchery `start-windows.bat` / `start-macos.command` / `start-linux.sh` przy pierwszym
uruchomieniu same instalują zależności (bez skryptów instalacyjnych) i budują front.

Serwer słucha tylko na `127.0.0.1` (zmienne: `PORT`, `HOST`, `OSINT_CACHE_TTL_MS`,
`OSINT_IG_TIMEOUT_MS`, `OSINT_ALLOWED_ORIGINS`, `OSINT_ALLOWED_HOSTS`).

**Bezpieczeństwo serwera.** Serwer przyjmuje tylko nagłówek `Host` wskazujący na ten
komputer (`127.0.0.1`, `localhost`, `[::1]`), więc obca strona nie odczyta API przez
DNS rebinding. Odrzuca też zapytania z obcych stron (nagłówek `Origin` spoza
`OSINT_ALLOWED_ORIGINS`). Okno logowania i import sesji z Firefoksa działają wyłącznie
z tego samego komputera. Jeśli świadomie udostępniasz serwer w sieci lokalnej (`HOST=0.0.0.0`),
dopisz adres do `OSINT_ALLOWED_HOSTS`, np. `OSINT_ALLOWED_HOSTS=192.168.1.10:8000`.

### Gdy Instagram zmieni zapytania (autotest)

Program korzysta z nieoficjalnych zapytań Instagrama, których identyfikatory
(`doc_id`, `query_hash`) Instagram co jakiś czas zmienia. **Narzędzia → Autotest
połączenia z Instagramem** sprawdza każde zapytanie z osobna na znanym profilu i
mówi, które przestało działać oraz który klucz poprawić. Nowe wartości wpisujesz
w pliku JSON — bez przebudowy i bez restartu programu:

- `~/.osint-ig/ig-queries.json` (Windows: `C:\Users\<nazwa>\.osint-ig\ig-queries.json`)
  albo ścieżka z `OSINT_IG_QUERIES`;
- tylko zmienione klucze, np. `{ "profilePosts": "1234567890123456" }`;
- klucze: `appId`, `viewerQueryHash`, `profilePageContent`, `profilePosts`.

Nowy `doc_id` znajdziesz w przeglądarce: zalogowany instagram.com → DevTools →
Sieć → filtr „graphql” → otwórz profil → zapytanie o nazwie z autotestu → pole `doc_id`.

Gdy Instagram odmówi zapytaniu **bez sesji** (limit adresu IP, częsty w chmurze),
autotest oznacza je ostrzeżeniem i dalej sprawdza zapytania z sesją: mają one
osobny limit, więc taka odmowa nie jest błędem konfiguracji.

### Test na żywo (`npm run test:live`)

Jedna komenda sprawdza cały program na prawdziwym Instagramie i kończy się
raportem z analizą: co nie działa i czyja to wina (program, Instagram, sesja, sieć).
Na końcu pisze **„DZIAŁA GIT ✅”** albo listę problemów z opisem, co zrobić.

```bash
npm run test:live                         # otwiera okno, w którym logujesz się na Instagrama
npm run test:live -- --firefox            # sesja z Firefoksa na tym komputerze
npm run test:live -- --extension          # sesja z rozszerzenia: kliknij w nim „Połącz z aplikacją OSINT-IG”
npm run test:live -- --cookie-file=PLIK   # ciasteczka z pliku (format jak w widoku Sesja IG)
npm run test:live -- --anon               # tylko zapytania bez sesji
```

- Sprawdza: konto sesji, autotest zapytań, analizę własnego profilu (z sesją) i
  publicznego bez sesji, listy obserwujących i obserwowanych, rolki i ich
  polubienia, „Zmiany obserwujących” (sprawdzenie, pliki HTML/PDF, porównanie),
  magazyn danych.
- Tylko odczyt, ok. 30 zapytań do IG z przerwą 12 s między krokami (`--pause=…`).
  Limit IG, checkpoint albo odrzucona sesja zatrzymują dalsze kroki z sesją.
- Ciasteczka nie trafiają do raportu, logów ani plików. Nazwa własnego konta jest
  maskowana (`--no-mask` ją pokazuje), a z list osób raport podaje tylko liczby.
- Raport testowy „Zmian obserwujących” jest na końcu usuwany (`--keep-report` go zostawia).
- Wynik: na ekranie i w `~/.osint-ig/test-na-zywo/raport-….md`. Gdy okno logowania się nie
  otworzy, test szuka sesji w Firefoksie. Przy `--extension` zamknij kartę aplikacji, inaczej
  to ona przejmie sesję.
- Test nie zapamiętuje konta: przy każdym uruchomieniu logujesz się od nowa.
- Raport trafia od razu do schowka, jeśli system ma narzędzie do kopiowania (na Linuksie `xclip`,
  `xsel` albo `wl-copy`); `--no-copy` to wyłącza.

### Endpointy API

Analiza z połączoną sesją najpierw pyta `web_profile_info`, a gdy Instagram je odrzuci
(ściana logowania, zmieniony format), pobiera profil i 12 postów zapytaniami web GraphQL.
Limit 429, checkpoint i konto prywatne nie uruchamiają drugiego zapytania, żeby nie
przedłużać blokady. Komentarze i demografia są dostępne wyłącznie, gdy odpowiedź
zawiera odpowiednią próbkę; aplikacja nie tworzy ich z brakujących danych.

| Endpoint | Rola |
|----------|------|
| `GET /api/profile?username=[&fresh=1][&stream=1]` | analiza profilu; `stream=1` → SSE z krokami na żywo |
| `GET /api/list?username=&type=followers\|following` | lista przez sesję IG (nagłówek `x-ig-session`) |
| `GET /api/whoami` | weryfikacja cookie sesji |
| `GET /api/login` | okno logowania (tylko z tego komputera, nagłówek `x-osint-bridge: 1`); zwraca sesję i sprawdzone konto |
| `GET /api/selftest[?username=instagram]` | autotest zapytań do IG (sesja opcjonalna) |
| `GET /api/followers/page?username=&userId=[&cursor=]` | jedna strona obserwujących (do automatycznej analizy z punktami kontrolnymi) |
| `GET /api/import/firefox` | odczyt zalogowanej sesji IG z lokalnego Firefoksa (tylko z tego komputera) |
| `GET /api/img?url=` | proxy miniatur (tylko CDN IG) |
| `GET /api/health` | stan silnika, blokada IG, pamięć podręczna |
| `GET /api/cooldown/reset`, `GET /api/cache/clear` | ręczne zdjęcie blokady / wyczyszczenie pamięci |

## Tempo i dzienny limit (ochrona przed limitem Instagrama)

W panelu **Analiza wielu kont** (Ctrl+Shift+K) są dwa pokrętła, które zmniejszają ryzyko
limitu 429 i blokady konta — bez żadnych sztuczek, po prostu wolniej i mniej:

- **Tempo** — suwak pauzy między kontami, 2 s – 2 min (skala logarytmiczna), z podglądem
  „ile kont na minutę” i ostrzeżeniem przy szybkim tempie. Każda pauza ma losowy rozrzut ±30%.
  Dotyczy kolejki kont i stron listy obserwujących.
- **Dzienny limit operacji na konto** — domyślnie 300, `0` = bez limitu. Operacja to jedna
  analiza profilu albo jedna strona listy obserwujących (to 1–4 zapytań do Instagrama).
  Licznik jest osobny dla każdego konta z puli i zeruje się o północy czasu lokalnego.
  Konto, które wyczerpało limit, jest pomijane; gdy limit wyczerpią wszystkie, kolejka się
  **wstrzymuje** (nie przechodzi po cichu na zapytania anonimowe), a panel mówi, dlaczego
  i co zrobić: zwiększyć limit, dodać konto albo wznowić po północy.

Limit nie obejmuje pracy bez połączonego konta (anonimowo) — tam działa tylko tempo. Pobranie
list z przycisku „Pobierz” w grafie ma własne losowe pauzy 0,5–5 s po stronie serwera
(`OSINT_IG_LIST_DELAY_MIN_MS` / `OSINT_IG_LIST_DELAY_MAX_MS`) i też liczy się do limitu.

## Automatyczna analiza obserwujących

Otwórz publiczny profil w aplikacji i kliknij **Analizuj obserwujących**.
Wybierz **Wszyscy dostępni** albo liczbę kont i uruchom analizę. Aplikacja pobiera
kolejne strony obserwujących i analizuje konta po kolei, z ustawioną pauzą.
Wyniki trafiają do sesji i grafu; gotowe profile i duplikaty są pomijane.

Kolejkę można wstrzymać, wznowić lub wyczyścić. Jej postęp i kursor listy zapisują
się lokalnie; po restarcie kliknij **Wznów**. Po 429 aplikacja czeka, a po utracie
sesji zatrzymuje pracę. Prywatne konta mają analizę dostępnych danych profilu,
bez postów, których sesja nie może zobaczyć. Analiza nie uruchamia kolejnych
analiz obserwujących znalezionych kont.

Instagram może ograniczyć widoczną listę niezależnie od liczby obserwujących.
Panel oznacza taki wynik jako częściowy; **Wszyscy dostępni** obejmuje konta,
które Instagram rzeczywiście udostępnił połączonej sesji.

## Podłączenie konta Instagram

Kliknij **Zaloguj się** (ekran startowy, zakładka *Sesja IG* albo komunikat o błędzie). Otworzy się okno Chrome lub Edge
ze stroną Instagrama. Zaloguj się w nim na **konto pomocnicze** (nie główne: to scraping, grozi blokadą). Okno zamknie
się samo, a program od razu sprawdzi, jakie to konto.

- Hasło wpisujesz na stronie Instagrama. Program go nie odczytuje: z tego okna bierze tylko ciasteczka i adresy stron.
- Okno jest prywatne i ma osobny, jednorazowy profil, kasowany po zamknięciu. Twoja zwykła przeglądarka zostaje nietknięta.
- Gdy Instagram poprosi o kod albo potwierdzenie konta, zrób to w tym samym oknie. Poczeka na Ciebie do 10 minut.
- Oknem steruje program i Instagram może to zauważyć (`navigator.webdriver`). Program tego nie ukrywa, więc
  Instagram może poprosić o dodatkowe potwierdzenie albo wysłać maila o nowym logowaniu.
- Potrzebny jest Chrome, Edge, Chromium albo Brave. Inną przeglądarkę z tej rodziny wskażesz w `OSINT_BROWSER`.

### Inne sposoby

Gdy okno logowania nie działa, konto podłączysz w zakładce **Sesja IG** przez rozszerzenie:

1. Zainstaluj rozszerzenie z folderu `extension/` (chrome://extensions lub edge://extensions → tryb dewelopera → „Załaduj rozpakowane”).
2. Zaloguj się na instagram.com na **koncie pomocniczym** (nie głównym: to scraping, grozi blokadą).
3. Uruchom aktualną aplikację OSINT-IG. Kliknij ikonę rozszerzenia → **„Połącz z aplikacją OSINT-IG”**.
4. Aplikacja automatycznie odbierze sesję i sprawdzi konto. Wtyczka potwierdzi połączenie po udanej weryfikacji.

Po aktualizacji odśwież rozszerzenie w chrome://extensions / edge://extensions.
Połączenie korzysta z lokalnego portu `17654`; uruchom tylko jedną instancję aplikacji.
Ręczny import przez schowek nadal jest dostępny.

Działa też bez rozszerzenia (zakładki **Wklej** i **Plik**): nagłówek `Cookie:` z DevTools, JSON z Cookie-Editor /
EditThisCookie, plik `cookies.txt` (Netscape) albo sama wartość `sessionid`. Format rozpoznaje się sam; zostają tylko
ciasteczka instagram.com z białej listy (`sessionid`, `csrftoken`, `ds_user_id`, `mid`, …), a token CSRF trafia do
nagłówka zapytań jak w przeglądarce.

Ciasteczka leżą tylko na tym urządzeniu (localStorage / magazyn aplikacji), nie trafiają do zapisu sesji ani eksportów,
serwer ich nie zapisuje ani nie loguje (w diagnostyce widać wyłącznie nazwy). „Odłącz i usuń” kasuje je od razu.

## Płeć odbiorców — jak to działa i czego NIE pokazuje

**To nie jest demografia obserwujących.** Prawdziwego rozkładu płci followersów
nie da się zdobyć dla cudzego profilu — Instagram udostępnia go wyłącznie
właścicielowi konta (Insights, konto Pro/Creator, przez oficjalne Graph API z
jego tokenem).

Zamiast tego moduł robi **uczciwy szacunek**: z danych profilu bierze
**podglądową próbkę** osób komentujących i lajkujących ostatnie posty (kilka–
kilkadziesiąt nazw, bez dodatkowych zapytań do IG) i **zgaduje płeć z imienia**
w nazwie użytkownika / nazwie wyświetlanej. Osoby bez rozpoznanego imienia
trafiają do kategorii „nieokreślona". Wynik jest obarczony dużym błędem i
wyraźnie tak oznaczony w UI.

### Słownik imion

Dopasowanie korzysta ze słownika `api/names-data.json` (~24 tys. imion żeńskich
i ~30 tys. męskich, z diakrytykami i w formie ASCII). **Runtime nie ma żadnych
zależności** — ładuje tylko gotowy JSON. Słownik jest generowany skryptem
`api/build-names.mjs` z otwartych zbiorów:

- **oficjalny rejestr PESEL** (osoby żyjące, stan 2021) — autorytatywne źródło
  dla polskich imion wraz z liczbą wystąpień; pliki w `api/data/pesel/`
  (patrz [PROVENANCE](api/data/pesel/PROVENANCE.md)),
- [`gender-detection`](https://www.npmjs.com/package/gender-detection) — wielojęzyczny słownik imię→płeć,
- [`human-names`](https://www.npmjs.com/package/human-names) — imiona EN/IT/FR/DE/ES/NL,
- [`@stdlib/datasets-*-first-names-en`](https://www.npmjs.com/package/@stdlib/datasets-female-first-names-en) — angielskie (dane SSA),
- [`imieniny`](https://www.npmjs.com/package/imieniny) — polski kalendarz imienin (z heurystyką płci PL),
- kuratorski suplement najpopularniejszych polskich imion i zdrobnień.

Płeć każdego imienia rozstrzygana jest **głosowaniem** źródeł (PESEL ma
najwyższą wagę); imiona faktycznie uniseks (remis / uniseks w PESEL) są
pomijane. Dzięki PESEL poprawnie rozpoznawane są też przypadki łamiące regułę
końcówki (męskie na -a: Barnaba, Kosma; żeńskie nie na -a: Noemi, Ingrid) oraz
rzadkie imiona obce. Regeneracja:

```bash
npm install          # instaluje devDependencies (tylko do budowy słownika)
npm run build:names  # nadpisuje api/names-data.json
```

## Skąd dane / ograniczenia

- Działa dla **profili publicznych**. Prywatne nie udostępniają treści i próbki.
- Pobieranie jest **best-effort** — Instagram bywa kapryśny (limity, zmiany,
  prośba o logowanie). Przy niepowodzeniu wchodzi tryb ręczny.
- Analiza profilu działa też bez sesji IG, ale Instagram często odmawia takim
  zapytaniom. Listy obserwujących, rolki i polubienia wymagają własnej sesji
  (widok *Sesja IG*); to wbrew ToS i grozi blokadą konta, więc używaj pomocniczego.
- Korzystaj zgodnie z [regulaminem Instagrama](https://help.instagram.com/581066165581870)
  i obowiązującym prawem.

## Pliki

| Ścieżka | Rola |
|---------|------|
| `src/App.tsx`, `src/views/` | powłoka aplikacji i widoki (przegląd, treści, odbiorcy, graf, wpływ, porównanie, aktywność, sesja, narzędzia) |
| `src/components/` | sidebar, dok aktywności, panel błędu, graf (canvas), kolejka, notatki, mapa publikacji; `ui/` = shadcn |
| `src/lib/api.ts` | klient API: strumień SSE przez fetch, błędy z diagnostyką |
| `src/lib/store.ts`, `actions.ts` | stan aplikacji, zadania, log, kolejka |
| `src/lib/persist.ts` | zapis sesji w IndexedDB, import |
| `src/lib/graph.ts` | model sieci + centralności i ranking wpływu |
| `src/lib/exporters.ts` | CSV, GEXF, Cypher, JSON node-link |
| `api/server.js` | routing, SSE, cache, proxy obrazków, statyczny front |
| `api/instagram.js` | zapytania do IG z diagnostyką i ochroną przed limitem |
| `api/login-window.js`, `api/browsers.js` | okno logowania na Instagrama, szukanie zainstalowanych przeglądarek |
| `api/errors.js`, `api/trace.js` | ustrukturyzowane błędy i kroki zadań |
| `api/normalize.js`, `api/content.js`, `api/names.js` | normalizacja, tematyka/wydźwięk, heurystyka płci |
| `src-tauri/` | powłoka desktop (Rust): start sidecara, log silnika do UI |
| `scripts/` | `dev.mjs`, `build-sidecar.mjs` (Node SEA), `make-icon.mjs` |
| `extension/` | rozszerzenie Chrome/Edge (MV3) |
| `social_analytics/` | moduł Python (dashboard :8100), funkcje grafu przeniesione do aplikacji |


### Duże zbiory kont

- W kolejce można wkleić nazwy albo użyć **Importuj konta z TXT / CSV** (do 32 MB). Plik zawiera jedną nazwę lub link IG na wiersz, bez nagłówka. Gotowe wyniki i duplikaty są pomijane.
- Kolejka i lista zapisanych profili pokazują po 50 pozycji na stronie. Pasek boczny pozwala wyszukiwać po nazwie konta, nazwie profilu lub tagu oraz filtrować po stanie analizy. Paleta Ctrl K pokazuje do 50 pasujących kont.
- Profil i checkpoint kolejki są zapisywane razem w IndexedDB. Zapis przyrostowy dotyczy tylko zmienionych profili; po każdym ukończonym koncie kolejka czeka na zatwierdzenie zapisu. Stary zapis sesji migruje automatycznie. Po restarcie kolejka wraca wstrzymana — kliknij **Wznów**.
- Po przejściowym błędzie połączenia kolejka ponawia konto z odstępami 5, 10 i 20 sekund, a przy utrzymującej się awarii zatrzymuje się bez usuwania oczekujących kont. HTTP 429 respektuje czas oczekiwania serwera. Błąd zapisu zatrzymuje pracę i pokazuje **Ponów zapis**. Ciasteczka i logi nie trafiają do checkpointu.
- Graf pokazuje maksymalnie 400 węzłów i 4000 relacji, z pierwszeństwem otoczenia wybranego konta. Wyszukiwanie działa w całej sieci. Eksport JSON/CSV/GEXF/Cypher zawiera całą sieć; PNG przedstawia aktualny widok. Dla dużych sieci CSV/GEXF pomijają kosztowny ranking centralności. Ranking w interfejsie wyraźnie podaje zakres fragmentu.
- Porównanie obejmuje do 6 profili na stronie; filtr i przyciski stron pozwalają przejść przez cały zbiór. Wspólne powiązania dotyczą wyświetlanych kont.

Testy obciążeniowe obejmują 100 000 oczekujących nazw i 10 000 zapisanych profili syntetycznych, również po ponownym otwarciu interfejsu. Nie oznacza to wykonania 100 000 rzeczywistych analiz ani gwarancji dostępu do wszystkich obserwujących: tempo i dostępność danych nadal zależą od Instagrama, a pamięć i dysk od urządzenia. Wyniki pozostają lokalne; eksport i usunięcie sesji są dostępne w **Narzędziach**.
