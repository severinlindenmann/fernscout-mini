/* fernscout-mini reader: map, trip sheet, days, weather, budget, trips, sign-in, comments, hearts and (in mini preview)
   the sync bar. Built from the round-7 mockup with the owner's choices; data from the server (api.js, docs/api.md). */
(async function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const I = (n, s = 18, w = 1.75) => Icon.svg(n, s, w);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  /* no emoji anywhere: strip them from every piece of content text */
  const EMO = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}️‍]/gu;
  const plain = s => String(s == null ? '' : s).replace(EMO, '').replace(/[ \t]{2,}/g, ' ').trim();
  const clean = s => esc(plain(s));
  const TODAY = new Date().toLocaleDateString('en-CA'); /* YYYY-MM-DD, local */
  /* LIVE: the trip the family is on now, else the newest one (set at boot from the trip list). DELAY_H: how old the
     position shown is (live.delayHours on the server). */
  let LIVE = null, DELAY_H = 6;
  const desktop = () => matchMedia('(min-width:900px)').matches;
  const reduced = () => matchMedia('(prefers-reduced-motion:reduce)').matches;
  const hash = s => [...String(s)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const isFlight = m => m === 'flight' || m === 'plane';
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const AC = () => Mini.accent();
  const cssv = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const FI = ' class="fi" onload="Mini.imgOk(this)" onerror="Mini.imgErr(this)"';
  /* PER-70: a photo that fails (a slow resize, a dropped connection) asks again for the next smaller copy, then the
     same copy once more; after that a calm placeholder instead of the browser's broken-image icon.
     PER-77: the app can be offline for a minute or two (a restart for an update gives 502s), so behind the placeholder
     the photo is asked for again after 4, 10, 20, 40 and 60 s and when the phone is back online; it then replaces it */
  const LATER = [4, 10, 20, 40, 60];
  const again = (im, u, r) => { im.loading = 'eager'; im.src = u.replace(/&r=\d+/, '') + '&r=' + r; };
  Mini.imgOk = im => {
    im.classList.add('ld'); const g = im.previousElementSibling;
    if (g && g.classList.contains('fi-gone')) { g.remove(); im.hidden = false; const ph = im.closest('.ph'); if (ph) ph.classList.remove('gone'); }
  };
  Mini.imgErr = im => {
    const u = im.currentSrc || im.getAttribute('src') || '', n = +(im.dataset.retry || 0), m = u.match(/([?&])w=(\d+)/);
    if (m && n < 2) { im.dataset.retry = n + 1; const w = { 2000: 1280, 1280: 640 }[m[2]] || m[2]; im.removeAttribute('srcset');
      again(im, u.replace(/([?&])w=\d+/, '$1w=' + w), n + 1); return; }
    if (!im.hidden) {
      const g = document.createElement('span'); g.className = 'fi-gone'; g.setAttribute('role', 'img'); g.setAttribute('aria-label', uiT('photoGone'));
      g.innerHTML = I('camera', 22, 1.8) + `<em>${esc(uiT('photoGone'))}</em>`;
      const ph = im.closest('.ph'); if (ph) ph.classList.add('gone'); im.hidden = true; im.before(g);
    }
    const k = +(im.dataset.later || 0); if (k >= LATER.length || !m) return; im.dataset.later = k + 1;
    let t = 0; const go = () => { clearTimeout(t); removeEventListener('online', go); if (im.isConnected && im.hidden) again(im, u, 3 + k); };
    t = setTimeout(go, LATER[k] * 1000); addEventListener('online', go);
  };

  /* Americas shifted by 360 degrees so the 2027 plan crosses the Pacific */
  const shL = lon => lon < 0 ? lon + 360 : lon;

  /* ---------- state ---------- */
  /* kept in this browser: language, theme, text size, hints, which days were seen. Who is signed in comes from the
     server (api/me), the preview state from api/preview. */
  const KEY = 'fernscout-mini';
  const defaults = () => ({ guest: null, known: null, lang: 'de', local: false, as: 'guest', synced: false, hint: false, seen: {}, lastVisit: null, theme: null, fs: 'l', pos: null, seenTo: {} }); /* PER-21: pos = {trip, date} last looked at; seenTo = newest day seen per trip */ /* text size Gross by default (owner, 29 Nov) */
  let S = defaults();
  try { S = { ...defaults(), ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch (e) {}
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} };
  const q = new URLSearchParams(location.search);
  /* a group invite link sends the visitor here with ?invite=<code>; it stays in the address until sign-in */
  const INVITE = /^[a-z0-9-]{4,40}$/.test(q.get('invite') || '') ? q.get('invite') : null;
  S.guest = null; S.local = false; /* never trusted from storage: set at boot by the server */
  /* guest-only by default: somebody who is not signed in sees the landing page */
  /* PER-19: 'Als Gast umschauen' (looking) opens the trip page with what the server gives a visitor: the trips,
     days and photos marked public. No comments, hearts, weather or clock; the account button signs in. */
  let looking = false;
  const stranger = () => (S.local ? S.as === 'stranger' : !S.guest) && !looking;
  const myName = () => (S.guest && S.guest.name) || '';
  /* days newer than the last visit get a 'neu' dot */
  const LAST_VISIT = S.lastVisit || TODAY;
  if (S.lastVisit !== TODAY) { S.lastVisit = TODAY; save(); }

  /* ---------- UI text: de / en / hu (entry text comes from the data) ---------- */
  const pl = (n, one, many) => n === 1 ? one : many;
  const T = {
    de: {
      tagline: 'Unser Reisetagebuch, für Familie und Freunde.', code: 'Familiencode', next: 'Weiter', codeBad: 'Der Code stimmt nicht.', codeEmpty: 'Bitte Code eingeben.',
      linkHint: 'Mit dem Link von uns geht es direkt.', days: 'Tage', weather: 'Wetter', budget: 'Budget', trips: 'Reisen',
      nDays: n => `${n} ${pl(n, 'Tag', 'Tage')}`, dayOf: (i, n) => `Tag ${i}/${n}`, dayN: i => `Tag ${i}`, plan: 'Weltreise 2027',
      planSub: n => `ab 1. März 2027, in ${n} ${pl(n, 'Tag', 'Tagen')}`, planShort: n => `ab 1. März, in ${n} ${pl(n, 'Tag', 'Tagen')}`, now: 'Jetzt', newDot: 'Neu seit deinem letzten Besuch',
      ago: { m: n => `vor ${n} Min.`, h: n => `vor ${n} Std.`, d: n => `vor ${n} ${pl(n, 'Tag', 'Tagen')}` }, clock: 'Uhr',
      nPhotos: n => `${n} ${pl(n, 'Foto', 'Fotos')}`, photo: 'Foto', video: 'Video', openIt: 'öffnen',
      sun: (a, b) => `Sonnenaufgang ${a}, Sonnenuntergang ${b}`, fromTo: (a, b) => `${a} nach ${b}`, co2: n => `ca. ${n} kg CO₂ pro Person`, co2low: 'unter 1 kg CO₂ pro Person', cash: 'Bargeld',
      like: 'Gefällt mir', cph: 'Kommentar schreiben', send: 'Senden', untr: 'nicht übersetzt', hintDay: 'Tippe auf einen Tag, die Karte zeigt den Ort.', hintX: 'Hinweis schliessen',
      overview: 'Übersicht', again: 'Nochmals', againLong: 'Nochmals abspielen', replayEnd: 'Rückblick beendet', rbk: (i, n) => `Rückblick · Tag ${i} von ${n}`, close2: 'Beenden', prevDay: 'Vorheriger Tag', nextDay: 'Nächster Tag', fromHome: 'aus Zürich', nowIn: c => `Gerade in ${c}`,
      planLeft: n => `Noch ${n} ${pl(n, 'Tag', 'Tage')}`, backTo: s => `Zurück zu ${s}`, stages: 'Etappen', planOn: 'Wir schreiben hier, sobald es losgeht.', planSoon: 'Route folgt', moreP: 'Weitere Orte', fit: 'Ganze Route', play: 'Route abspielen', pause: 'Anhalten', today: 'Heute', nextH: 'Nächste Stunden', nextD: 'Nächste Tage', feels: n => `gefühlt ${n}`, todayHL: (a, b) => `heute ${a} / ${b}`,
      wxNote: h => `Aktualisiert mit dem Standort, ${h} Std. verzögert`, offline: 'Keine Verbindung, das Wetter stammt vom letzten Eintrag.', sofar: 'Bisher auf der Reise', wxTrip: 'Wetter auf der Reise',
      wxAvg: 'Höchsttemperatur im Schnitt', wxRain: r => pl(r, 'Regentag', 'Regentage'),
      wxSum: (a, r, mm) => `Höchsttemperatur im Schnitt ${a}, ${r} ${pl(r, 'Regentag', 'Regentage')}, ${mm} mm`, wxCond: ['klar', 'heiter', 'bedeckt', 'Nebel', 'Niesel', 'Regen', 'Schnee', 'Schauer', 'Gewitter'],
      of: 'von', used: (p, a, b) => `${p} % verbraucht, pro Tag ${a}, Plan ${b}`, course: 'Verlauf', perDay: 'Pro Tag', cats: 'Kategorien', places: 'Länder und Orte', colDays: 'Tage',
      cat: { flights: 'Flüge', accommodation: 'Unterkunft', food: 'Essen', activities: 'Aktivitäten', transport: 'Transport', other: 'Sonstiges', cash: 'Bargeld', doctor: 'Arzt' },
      catNote: k => `Balken = Anteil am Total. ${k} aus «Sonstiges» herausgelöst.`, catNote0: 'Balken = Anteil am Total.', and: 'und', cashNote: 'Bargeld = Abhebungen; was wir damit bezahlt haben, steht nicht einzeln drin.',
      everyDay: 'Jeder Tag', overPlan: 'rot = über Plan', noEntry: n => `schraffiert = ${n} ${pl(n, 'Tag', 'Tage')} ohne Eintrag`, dayAria: (d, v) => `${d}: ${v}`, dayNone: d => `${d}: kein Eintrag`,
      welcome: 'Willkommen', first: 'Vorname', needName: 'Bitte Vornamen eingeben.', done: 'Fertig', guestIn: 'Als Gast angemeldet', out: 'Abmelden', close: 'Schliessen', lang: 'Sprache',
      lbPrev: 'Zurück', lbNext: 'Weiter', menu: 'Konto und Sprache', by: 'Ein Projekt von severin.io', theme: 'Darstellung', dark: 'Dunkel', light: 'Hell',
      mode: { flight: 'Flug', plane: 'Flug', car: 'Auto', taxi: 'Taxi', bus: 'Bus', train: 'Zug', boat: 'Boot', ferry: 'Fähre', walk: 'zu Fuss', on_foot: 'zu Fuss', bike: 'Velo', motorbike: 'Töff' },
    },
    en: {
      tagline: 'Our travel diary, for family and friends.', code: 'Family code', next: 'Continue', codeBad: 'That code is not right.', codeEmpty: 'Please enter the code.',
      linkHint: 'With our link you go straight in.', days: 'Days', weather: 'Weather', budget: 'Budget', trips: 'Trips',
      nDays: n => `${n} ${pl(n, 'day', 'days')}`, dayOf: (i, n) => `Day ${i}/${n}`, dayN: i => `Day ${i}`, plan: 'World trip 2027',
      planSub: n => `from 1 March 2027, in ${n} ${pl(n, 'day', 'days')}`, planShort: n => `from 1 March, in ${n} ${pl(n, 'day', 'days')}`, now: 'Now', newDot: 'New since your last visit',
      ago: { m: n => `${n} min ago`, h: n => `${n} h ago`, d: n => `${n} ${pl(n, 'day', 'days')} ago` }, clock: '',
      nPhotos: n => `${n} ${pl(n, 'photo', 'photos')}`, photo: 'Photo', video: 'Video', openIt: 'open',
      sun: (a, b) => `Sunrise ${a}, sunset ${b}`, fromTo: (a, b) => `${a} to ${b}`, co2: n => `about ${n} kg CO₂ per person`, co2low: 'under 1 kg CO₂ per person', cash: 'Cash',
      like: 'Like', cph: 'Write a comment', send: 'Send', untr: 'not translated', hintDay: 'Tap a day and the map shows the place.', hintX: 'Dismiss hint',
      overview: 'Overview', again: 'Again', againLong: 'Play again', replayEnd: 'Replay finished', rbk: (i, n) => `Replay · day ${i} of ${n}`, close2: 'Finish', prevDay: 'Previous day', nextDay: 'Next day', fromHome: 'from Zurich', nowIn: c => `Currently in ${c}`,
      planLeft: n => `${n} ${pl(n, 'day', 'days')} to go`, backTo: s => `Back to ${s}`, stages: 'Stages', planOn: 'We will write here once we are on our way.', planSoon: 'Route to follow', moreP: 'Other places', fit: 'Whole route', play: 'Play route', pause: 'Pause', today: 'Today', nextH: 'Next hours', nextD: 'Next days', feels: n => `feels like ${n}`, todayHL: (a, b) => `today ${a} / ${b}`,
      wxNote: h => `Updated with the location, ${h} h delayed`, offline: 'No connection, the weather is from the latest entry.', sofar: 'So far on the trip', wxTrip: 'Weather on the trip',
      wxAvg: 'Average high', wxRain: r => pl(r, 'rainy day', 'rainy days'),
      wxSum: (a, r, mm) => `Average high ${a}, ${r} rainy ${pl(r, 'day', 'days')}, ${mm} mm`, wxCond: ['clear', 'mostly clear', 'overcast', 'fog', 'drizzle', 'rain', 'snow', 'showers', 'thunderstorm'],
      of: 'of', used: (p, a, b) => `${p} % used, per day ${a}, plan ${b}`, course: 'Over time', perDay: 'Per day', cats: 'Categories', places: 'Countries and places', colDays: 'Days',
      cat: { flights: 'Flights', accommodation: 'Accommodation', food: 'Food', activities: 'Activities', transport: 'Transport', other: 'Other', cash: 'Cash', doctor: 'Doctor' },
      catNote: k => `Bars = share of the total. ${k} taken out of “Other”.`, catNote0: 'Bars = share of the total.', and: 'and', cashNote: 'Cash = withdrawals; what we paid with it is not listed one by one.',
      everyDay: 'Every day', overPlan: 'red = over plan', noEntry: n => `hatched = ${n} ${pl(n, 'day', 'days')} without an entry`, dayAria: (d, v) => `${d}: ${v}`, dayNone: d => `${d}: no entry`,
      welcome: 'Welcome', first: 'First name', needName: 'Please enter your first name.', done: 'Done', guestIn: 'Signed in as guest', out: 'Sign out', close: 'Close', lang: 'Language',
      lbPrev: 'Previous', lbNext: 'Next', menu: 'Account and language', by: 'A project by severin.io', theme: 'Appearance', dark: 'Dark', light: 'Light',
      mode: { flight: 'Flight', plane: 'Flight', car: 'Car', taxi: 'Taxi', bus: 'Bus', train: 'Train', boat: 'Boat', ferry: 'Ferry', walk: 'On foot', on_foot: 'On foot', bike: 'Bike', motorbike: 'Motorbike' },
    },
    hu: {
      tagline: 'Utazási naplónk családnak és barátoknak.', code: 'Családi kód', next: 'Tovább', codeBad: 'A kód nem helyes.', codeEmpty: 'Kérlek, add meg a kódot.',
      linkHint: 'A tőlünk kapott linkkel azonnal belépsz.', days: 'Napok', weather: 'Időjárás', budget: 'Költségek', trips: 'Utak',
      nDays: n => `${n} nap`, dayOf: (i, n) => `${i}/${n}. nap`, dayN: i => `${i}. nap`, plan: 'Világkörüli út 2027',
      planSub: n => `2027. március 1-jétől, ${n} nap múlva`, planShort: n => `március 1-jétől, ${n} nap múlva`, now: 'Most', newDot: 'Új a legutóbbi látogatásod óta',
      ago: { m: n => `${n} perce`, h: n => `${n} órája`, d: n => `${n} napja` }, clock: '',
      nPhotos: n => `${n} fotó`, photo: 'Fotó', video: 'Videó', openIt: 'megnyitás',
      sun: (a, b) => `Napkelte ${a}, napnyugta ${b}`, fromTo: (a, b) => `${a} – ${b}`, co2: n => `kb. ${n} kg CO₂ fejenként`, co2low: 'kevesebb mint 1 kg CO₂ fejenként', cash: 'Készpénz',
      like: 'Tetszik', cph: 'Írj hozzászólást', send: 'Küldés', untr: 'nincs lefordítva', hintDay: 'Koppints egy napra, a térkép megmutatja a helyet.', hintX: 'Tipp bezárása',
      overview: 'Áttekintés', again: 'Újra', againLong: 'Újrajátszás', replayEnd: 'Visszatekintés vége', rbk: (i, n) => `Visszatekintés · ${i}/${n}. nap`, close2: 'Befejezés', prevDay: 'Előző nap', nextDay: 'Következő nap', fromHome: 'Zürichből', nowIn: c => `Most itt: ${c}`,
      planLeft: n => `Még ${n} nap`, backTo: s => `Vissza: ${s}`, stages: 'Szakaszok', planOn: 'Itt írunk majd, amint elindulunk.', planSoon: 'Útvonal hamarosan', moreP: 'További helyek', fit: 'Teljes útvonal', play: 'Útvonal lejátszása', pause: 'Szünet', today: 'Ma', nextH: 'Következő órák', nextD: 'Következő napok', feels: n => `hőérzet ${n}`, todayHL: (a, b) => `ma ${a} / ${b}`,
      wxNote: h => `Helyadatok alapján frissítve, ${h} órás késéssel`, offline: 'Nincs kapcsolat, az időjárás az utolsó bejegyzésből való.', sofar: 'Eddig az úton', wxTrip: 'Időjárás az úton',
      wxAvg: 'Átlagos legmagasabb hőmérséklet', wxRain: r => 'esős nap',
      wxSum: (a, r, mm) => `Átlagos legmagasabb hőmérséklet ${a}, ${r} esős nap, ${mm} mm`, wxCond: ['derült', 'enyhén felhős', 'borult', 'köd', 'szitálás', 'eső', 'hó', 'zápor', 'zivatar'],
      of: '/', used: (p, a, b) => `${p}% elköltve, naponta ${a}, terv ${b}`, course: 'Alakulás', perDay: 'Naponta', cats: 'Kategóriák', places: 'Országok és helyek', colDays: 'Nap',
      cat: { flights: 'Repülőjegyek', accommodation: 'Szállás', food: 'Étel', activities: 'Programok', transport: 'Közlekedés', other: 'Egyéb', cash: 'Készpénz', doctor: 'Orvos' },
      catNote: k => `Sáv = az összeg aránya. ${k} külön az „Egyéb” tételből.`, catNote0: 'Sáv = az összeg aránya.', and: 'és', cashNote: 'Készpénz = felvétel; hogy mire költöttük, nincs külön felsorolva.',
      everyDay: 'Minden nap', overPlan: 'piros = a terv felett', noEntry: n => `sraffozott = ${n} nap bejegyzés nélkül`, dayAria: (d, v) => `${d}: ${v}`, dayNone: d => `${d}: nincs bejegyzés`,
      welcome: 'Üdvözlünk', first: 'Keresztnév', needName: 'Kérlek, add meg a keresztneved.', done: 'Kész', guestIn: 'Vendégként bejelentkezve', out: 'Kijelentkezés', close: 'Bezárás', lang: 'Nyelv',
      lbPrev: 'Előző', lbNext: 'Következő', menu: 'Fiók és nyelv', by: 'A severin.io projektje', theme: 'Megjelenés', dark: 'Sötét', light: 'Világos',
      mode: { flight: 'Repülő', plane: 'Repülő', car: 'Autó', taxi: 'Taxi', bus: 'Busz', train: 'Vonat', boat: 'Hajó', ferry: 'Komp', walk: 'gyalog', on_foot: 'gyalog', bike: 'Kerékpár', motorbike: 'Motorkerékpár' },
    },
  };
  /* ==================== UI COPY: landing, sign-in, live line, comments and more; de, en and hu (FERN-36: hu added; a missing key falls back to de) ==================== */
  const T2 = {
    de: {
      by_lc: 'ein Projekt von severin.io', info: 'Über dieses Projekt', hintHelp: 'Den Code haben wir euch geschickt. Mit unserem Link braucht ihr ihn nicht.', codePh: 'Code aus unserer Nachricht', askUs: 'Keinen Code? Schreib uns',
      codeBad2: 'Der Code stimmt nicht. Bitte prüfe ihn noch einmal.', codeBad3: 'Der Code stimmt nicht. Öffne den Link aus unserer Nachricht.', forgot: 'Code vergessen?', askHelp: 'Frag Sevi oder Viki nach dem Code oder dem Link.',
      nameWhy: 'Damit wir sehen, wer kommentiert.', namePh: 'z. B. Grosi', go: 'Los geht\'s', goLong: 'Weiter zur Reise', later: 'Später',
      guestSub: 'Gastzugang zu dieser Reise', leaveGuest: 'Gastzugang verlassen', settings: 'Einstellungen', yourName: n => `Dein Name: ${n}`, change: 'Ändern', watchAs: n => `Du schaust als: ${n}`, roleGuest: 'Rolle: Gast',
      lastIn: (c, a) => `Zuletzt in ${c} · ${a}`, localTime: (tm, w) => `Ortszeit ${tm}${w ? ' · ' + w : ''}`, nDaysS: n => `${n} Tage`, nowHome: 'Jetzt wieder in Zürich',
      tapDay: 'Tippe auf einen Tag', seeAll: 'Alle ansehen', chipAll: n => `1 / ${n} · Alle Fotos`, sunS: 'Sonne', details: 'Details', lSun: 'Sonne', lWay: 'Weg', lSpend: 'Ausgaben', lCo2: 'CO₂', onMap: 'Auf der Karte', photoGone: 'Foto nicht verfügbar', nowHere: 'Jetzt hier', planStart: 'Start', planEnd: 'Ziel', planSpan: (a, b, n) => `${a} – ${b} · ${n} Stationen`,
      commentBtn: 'Kommentieren', comments: 'Kommentare', you: 'du', and: 'und', others: n => `${n} andere`, newest: 'Neuester Tag', auto: 'Automatisch', neu: 'neu', hide: 'Schliessen',
      inviteNote: 'Das ist ein Einladungslink: Wer ihn hat, kann sich damit anmelden. Gib ihn nur an Leute weiter, die mitlesen sollen.', tooMany: 'Zu viele Versuche. Bitte warte eine Stunde und versuch es dann nochmals.', linkOld: 'Dieser Link ist abgelaufen oder wurde schon benutzt. Lass dir einen neuen schicken.', noTrip: n => `Hallo ${n}. Hier gibt es für dich noch keine Reise. Schau bald wieder vorbei.`,
      codeWrong: 'Der Code stimmt nicht oder ist abgelaufen.', offline: 'Keine Verbindung. Bitte versuch es nochmals.', mailBad: 'Diese E-Mail-Adresse sieht nicht vollständig aus.',
      sendFail: 'Das hat nicht geklappt. Bitte versuch es nochmals.', heartsN: n => `${n} ${n === 1 ? 'Herz' : 'Herzen'}`,
      lang_de: 'Deutsch', lang_en: 'English', lang_hu: 'Magyar', ln: { de: { de: 'Deutsch', en: 'Englisch', hu: 'Ungarisch' }, en: { de: 'German', en: 'English', hu: 'Hungarian' }, hu: { de: 'Német', en: 'Angol', hu: 'Magyar' } },
    },
    en: {
      by_lc: 'a project by severin.io', info: 'About this project', hintHelp: 'We sent you the code. With our link you do not need it.', codePh: 'Code from our message', askUs: 'No code? Write to us',
      codeBad2: 'That code is not right. Please check it once more.', codeBad3: 'That code is not right. Open the link from our message.', forgot: 'Forgot the code?', askHelp: 'Ask Sevi or Viki for the code or the link.',
      nameWhy: 'So we can see who comments.', namePh: 'e.g. Grosi', go: 'Let\'s go', goLong: 'Continue to the trip', later: 'Later',
      guestSub: 'Guest access to this trip', leaveGuest: 'Leave guest access', settings: 'Settings', yourName: n => `Your name: ${n}`, change: 'Change', watchAs: n => `You are viewing as: ${n}`, roleGuest: 'Role: guest',
      lastIn: (c, a) => `Last seen in ${c} · ${a}`, localTime: (tm, w) => `Local time ${tm}${w ? ' · ' + w : ''}`, nDaysS: n => `${n} days`, nowHome: 'Now back in Zurich',
      tapDay: 'Tap a day', seeAll: 'See all', chipAll: n => `1 / ${n} · All photos`, sunS: 'Sun', details: 'Details', lSun: 'Sun', lWay: 'Route', lSpend: 'Spending', lCo2: 'CO₂', onMap: 'On the map', photoGone: 'Photo not available', nowHere: 'We are here', planStart: 'Start', planEnd: 'End', planSpan: (a, b, n) => `${a} – ${b} · ${n} stops`,
      commentBtn: 'Comment', comments: 'Comments', you: 'you', and: 'and', others: n => `${n} others`, newest: 'Latest day', auto: 'Automatic', neu: 'new', hide: 'Close',
      inviteNote: 'This is an invite link: anyone who has it can sign in with it. Share it only with people who should read along.', tooMany: 'Too many tries. Please wait an hour and try again.', linkOld: 'This link has expired or was already used. Ask for a new one.', noTrip: n => `Hello ${n}. There is no trip for you here yet. Come back soon.`,
      codeWrong: 'That code is wrong or has expired.', offline: 'No connection. Please try again.', mailBad: 'This e-mail address does not look complete.',
      sendFail: 'That did not work. Please try again.', heartsN: n => `${n} ${n === 1 ? 'heart' : 'hearts'}`,
    },
    hu: {
      by_lc: 'a severin.io projektje', info: 'A projektről', hintHelp: 'A kódot elküldtük nektek. A linkünkkel nincs rá szükség.', codePh: 'Kód az üzenetünkből', askUs: 'Nincs kódod? Írj nekünk',
      codeBad2: 'A kód nem helyes. Kérlek, ellenőrizd még egyszer.', codeBad3: 'A kód nem helyes. Nyisd meg az üzenetünkben lévő linket.', forgot: 'Elfelejtetted a kódot?', askHelp: 'Kérd el a kódot vagy a linket Sevitől vagy Vikitől.',
      nameWhy: 'Hogy lássuk, ki írt hozzászólást.', namePh: 'pl. Nagyi', go: 'Indulás', goLong: 'Tovább az utazáshoz', later: 'Később',
      guestSub: 'Vendéghozzáférés ehhez az utazáshoz', leaveGuest: 'Kilépés a vendéghozzáférésből', settings: 'Beállítások', yourName: n => `A neved: ${n}`, change: 'Módosítás', watchAs: n => `Így nézed: ${n}`, roleGuest: 'Szerep: vendég',
      lastIn: (c, a) => `Utoljára: ${c} · ${a}`, localTime: (tm, w) => `Helyi idő ${tm}${w ? ' · ' + w : ''}`, nDaysS: n => `${n} nap`, nowHome: 'Most újra Zürichben',
      tapDay: 'Koppints egy napra', seeAll: 'Összes megtekintése', chipAll: n => `1 / ${n} · Összes fotó`, sunS: 'Nap', details: 'Részletek', lSun: 'Nap', lWay: 'Út', lSpend: 'Kiadások', lCo2: 'CO₂',
      onMap: 'A térképen', photoGone: 'A fotó nem érhető el', nowHere: 'Itt vagyunk', planStart: 'Indulás', planEnd: 'Érkezés', planSpan: (a, b, n) => `${a} – ${b} · ${n} állomás`, commentBtn: 'Hozzászólás', comments: 'Hozzászólások', you: 'te', and: 'és', others: n => `további ${n} ember`, newest: 'Legújabb nap', auto: 'Automatikus', neu: 'új', hide: 'Bezárás',
      inviteNote: 'Ez egy meghívólink: bárki, akinél megvan, bejelentkezhet vele. Csak azokkal oszd meg, akiknek szintén olvasniuk kell.', tooMany: 'Túl sok próbálkozás. Kérlek, várj egy órát, és próbáld újra.', linkOld: 'Ez a link lejárt vagy már felhasználták. Kérj egy újat.', noTrip: n => `Szia ${n}! Itt még nincs utazás számodra. Nézz vissza hamarosan.`,
      codeWrong: 'A kód nem helyes vagy lejárt.', offline: 'Nincs kapcsolat. Kérlek, próbáld újra.', mailBad: 'Ez az e-mail-cím nem tűnik teljesnek.', sendFail: 'Ez nem sikerült. Kérlek, próbáld újra.', heartsN: n => `${n} szív`,
    },
  };
  /* FERN-36: words the map draft added, and words that were written into the code in German */
  Object.assign(T.de, { replayL: 'Rückblick', nowBtn: 'Jetzt', toHere: 'Zum aktuellen Ort', allDaysL: 'Zurück zu allen Tagen', allDays: 'Alle Tage', shareDay: 'Diesen Tag teilen', beforeAfter: 'Vor und nach der Reise', yearH: 'Jahr', codeSent: m => `Wir haben einen Code an <b>${m}</b> geschickt. Du kannst auch einfach auf den Link in der Mail tippen.`, codeLbl: 'Code aus der Mail', signInB: 'Anmelden', resendB: 'Code nochmals schicken', otherMail: 'Andere Adresse', welcomeBack: (n, m) => `Willkommen zurück, <b>${n}</b>. Deine Anmeldung ist abgelaufen. Wir schicken dir einen neuen Link an ${m}.`, newLinkB: 'Neuen Link schicken', notMe: n => `Nicht ${n}?`, emailL: 'E-Mail', mailPh: 'name@beispiel.ch', sendCodeB: 'Code schicken', codeFine: 'Du bekommst einen Code per Mail und bleibst danach ein Jahr angemeldet.', codeOnWay: 'Neuer Code ist unterwegs.', resendIn: n => `Nochmals schicken (${n} s)`, lastInC: c => `Zuletzt in ${c}`, ourTitle: (wd, d) => `Bei uns: ${wd}, ${d}`, ourAria: (p, tm, d) => `Bei uns in ${p} ist es ${tm}, ${d}`, grabL: 'Fenster aufziehen', spendCourse: 'Ausgaben im Verlauf', spendPerDay: 'Ausgaben pro Tag', dayW: 'Tag', timeline: 'Zeitleiste', wWind: 'Wind', wRain: 'Regen', wRise: 'Aufgang', wSet: 'Untergang', wxAhead: 'Was uns erwartet', planWx: (d, n) => `Übliches Wetter an den Orten der Weltreise 2027, ab ${d} · noch ${n} ${pl(n, 'Tag', 'Tage')}. Regen = Chance auf einen Regentag.`, morePlaces: n => `und ${n} weitere Orte`, perDayL: 'Pro Tag', bookedH: 'Im Voraus gebucht', bookedOf: x => `davon ${x} im Voraus gebucht`, planPerDay: 'Geplant pro Tag', planned: 'Geplant', planStart: n => `Start 1. März 2027 · noch ${n} ${pl(n, 'Tag', 'Tage')}`, tripsH: 'Unsere Reisen', tripsSince: (n, y) => `${n} ${pl(n, 'Reise', 'Reisen')} seit ${y}`, tagOn: 'Unterwegs', tagLast: 'Zuletzt', liveAgo: n => `vor ${n} Std. hier`, dayIn: (i, n) => `Tag ${i} von ${n}`, speedL: n => `Tempo ${n}-fach, tippen zum Ändern`, accL: n => `Konto: ${n}`,
    allMap: 'Alle Reisen auf der Karte', allMapSub: 'Alle Länder, in denen wir waren', allT: 'Alle Reisen', back: 'Zurück', nTrips: n => `${n} ${pl(n, 'Reise', 'Reisen')}`, nLands: n => `${n} ${pl(n, 'Land', 'Länder')}`,
    visited: 'Besucht', selected: 'Ausgewählt', openT: 'Öffnen', openTrip: 'Reise öffnen', sameTime: 'gleiche Zeit wie bei dir', tzDiff: (h, ahead) => `${h} Std. ${ahead ? 'weiter' : 'zurück'} als bei dir`, mapOf: s => s ? `Karte: ${s}` : 'Karte', mapRole: 'Karte',
    daysNew: n => `${n} ${pl(n, 'neuer Tag', 'neue Tage')}`, daysChg: n => `${n} ${pl(n, 'Tag geändert', 'Tage geändert')}` });
  Object.assign(T.en, { replayL: 'Replay', nowBtn: 'Now', toHere: 'To the current place', allDaysL: 'Back to all days', allDays: 'All days', shareDay: 'Share this day', beforeAfter: 'Before and after the trip', yearH: 'Year', codeSent: m => `We sent a code to <b>${m}</b>. You can also just tap the link in the mail.`, codeLbl: 'Code from the mail', signInB: 'Sign in', resendB: 'Send the code again', otherMail: 'Other address', welcomeBack: (n, m) => `Welcome back, <b>${n}</b>. Your sign-in has expired. We will send a new link to ${m}.`, newLinkB: 'Send a new link', notMe: n => `Not ${n}?`, emailL: 'Email', mailPh: 'name@example.com', sendCodeB: 'Send code', codeFine: 'You get a code by mail and then stay signed in for a year.', codeOnWay: 'A new code is on its way.', resendIn: n => `Send again (${n} s)`, lastInC: c => `Last in ${c}`, ourTitle: (wd, d) => `With us: ${wd}, ${d}`, ourAria: (p, tm, d) => `In ${p} it is ${tm} for us, ${d}`, grabL: 'Open the panel', spendCourse: 'Spending over time', spendPerDay: 'Spending per day', dayW: 'Day', timeline: 'Timeline', wWind: 'Wind', wRain: 'Rain', wRise: 'Sunrise', wSet: 'Sunset', wxAhead: 'What awaits us', planWx: (d, n) => `Typical weather at the places of the 2027 world trip, from ${d} · ${n} ${pl(n, 'day', 'days')} to go. Rain = chance of a rainy day.`, morePlaces: n => `and ${n} more places`, perDayL: 'Per day', bookedH: 'Booked ahead', bookedOf: x => `${x} of it booked ahead`, planPerDay: 'Planned per day', planned: 'Planned', planStart: n => `Starts 1 March 2027 · ${n} ${pl(n, 'day', 'days')} to go`, tripsH: 'Our trips', tripsSince: (n, y) => `${n} ${pl(n, 'trip', 'trips')} since ${y}`, tagOn: 'On the road', tagLast: 'Last', liveAgo: n => `here ${n} h ago`, dayIn: (i, n) => `Day ${i} of ${n}`, speedL: n => `Speed ${n}×, tap to change`, accL: n => `Account: ${n}`,
    allMap: 'All trips on the map', allMapSub: 'Every country we have been to', allT: 'All trips', back: 'Back', nTrips: n => `${n} ${pl(n, 'trip', 'trips')}`, nLands: n => `${n} ${pl(n, 'country', 'countries')}`,
    visited: 'Visited', selected: 'Selected', openT: 'Open', openTrip: 'Open trip', sameTime: 'same time as you', tzDiff: (h, ahead) => `${h} h ${ahead ? 'ahead of' : 'behind'} you`, mapOf: s => s ? `Map: ${s}` : 'Map', mapRole: 'Map',
    daysNew: n => `${n} new ${pl(n, 'day', 'days')}`, daysChg: n => `${n} ${pl(n, 'day', 'days')} changed` });
  Object.assign(T.hu, { replayL: 'Visszatekintés', nowBtn: 'Most', toHere: 'Az aktuális helyre', allDaysL: 'Vissza az összes naphoz', allDays: 'Összes nap', shareDay: 'Nap megosztása', beforeAfter: 'Az utazás előtt és után', yearH: 'Év', codeSent: m => `Kódot küldtünk ide: <b>${m}</b>. A levélben lévő linkre is koppinthatsz.`, codeLbl: 'Kód a levélből', signInB: 'Bejelentkezés', resendB: 'Kód újraküldése', otherMail: 'Másik cím', welcomeBack: (n, m) => `Üdv újra, <b>${n}</b>! A bejelentkezésed lejárt. Új linket küldünk ide: ${m}.`, newLinkB: 'Új link küldése', notMe: n => `Nem ${n} vagy?`, emailL: 'E-mail', mailPh: 'nev@pelda.hu', sendCodeB: 'Kód küldése', codeFine: 'E-mailben kapsz egy kódot, utána egy évig bejelentkezve maradsz.', codeOnWay: 'Úton van az új kód.', resendIn: n => `Újraküldés (${n} mp)`, lastInC: c => `Utoljára: ${c}`, ourTitle: (wd, d) => `Nálunk: ${wd}, ${d}`, ourAria: (p, tm, d) => `${p}: nálunk most ${tm} van, ${d}`, grabL: 'Panel kinyitása', spendCourse: 'Kiadások alakulása', spendPerDay: 'Napi kiadások', dayW: 'Nap', timeline: 'Idővonal', wWind: 'Szél', wRain: 'Eső', wRise: 'Napkelte', wSet: 'Napnyugta', wxAhead: 'Ami vár ránk', planWx: (d, n) => `Szokásos időjárás a 2027-es világkörüli út helyszínein, kezdés: ${d} · még ${n} nap. Eső = az esős nap esélye.`, morePlaces: n => `és még ${n} hely`, perDayL: 'Naponta', bookedH: 'Előre lefoglalva', bookedOf: x => `ebből ${x} előre lefoglalva`, planPerDay: 'Tervezett napi összeg', planned: 'Tervezett', planStart: n => `Indulás: 2027. március 1. · még ${n} nap`, tripsH: 'Utazásaink', tripsSince: (n, y) => `${n} utazás ${y} óta`, tagOn: 'Úton', tagLast: 'Utoljára', liveAgo: n => `${n} órája itt`, dayIn: (i, n) => `${i}. nap / ${n}`, speedL: n => `Sebesség ${n}×, koppints a váltáshoz`, accL: n => `Fiók: ${n}`,
    allMap: 'Minden utazás a térképen', allMapSub: 'Minden ország, ahol jártunk', allT: 'Minden utazás', back: 'Vissza', nTrips: n => `${n} utazás`, nLands: n => `${n} ország`,
    visited: 'Bejárt', selected: 'Kiválasztva', openT: 'Megnyitás', openTrip: 'Utazás megnyitása', sameTime: 'ugyanannyi az idő, mint nálad', tzDiff: (h, ahead) => `Nálunk ${h} órával ${ahead ? 'több' : 'kevesebb'} az idő, mint nálad`, mapOf: s => s ? `Térkép: ${s}` : 'Térkép', mapRole: 'Térkép',
    daysNew: n => `${n} új nap`, daysChg: n => `${n} nap módosult` });
  /* FERN-43: account sheet words that were still German in every language */
  Object.assign(T.de, { fsL: 'Schriftgrösse', fsN: 'Normal', fsLg: 'Gross', fsXl: 'Sehr gross', until: d => `angemeldet bis ${d}` });
  Object.assign(T.en, { fsL: 'Text size', fsN: 'Normal', fsLg: 'Large', fsXl: 'Very large', until: d => `signed in until ${d}` });
  Object.assign(T.hu, { fsL: 'Betűméret', fsN: 'Normál', fsLg: 'Nagy', fsXl: 'Nagyon nagy', until: d => `bejelentkezve eddig: ${d}` });
  /* PER-19: the start page offers two ways in; signing in asks only the e-mail (the name only on an invite link) */
  /* PER-24: easier for older readers (owner kept every idea) */
  Object.assign(T2.de, { film: 'Reisefilm ansehen', filmSub: 'mit Ton', fromStart: 'Von Anfang lesen', moreB: 'Mehr anzeigen', howH: 'So geht\'s', how1: 'Tippe auf einen Tag: Die Karte zeigt, wo wir waren.', how2: 'Zieh die Liste nach oben, um mehr Tage zu sehen.', how1D: 'Klicke auf einen Tag: Die Karte zeigt, wo wir waren.', how2D: 'Scrolle in der Liste rechts, um mehr Tage zu sehen.', how3: 'Drück auf «Rückblick»: Die Karte fährt die ganze Reise ab.', howOk: 'Verstanden' });
  Object.assign(T2.en, { film: 'Watch the trip film', filmSub: 'with sound', fromStart: 'Read from the start', moreB: 'Show more', howH: 'How it works', how1: 'Tap a day: the map shows where we were.', how2: 'Pull the list up to see more days.', how1D: 'Click a day: the map shows where we were.', how2D: 'Scroll the list on the right to see more days.', how3: 'Press "Replay": the map follows the whole trip.', howOk: 'Got it' });
  Object.assign(T2.hu, { film: 'Útifilm megnézése', filmSub: 'hanggal', fromStart: 'Olvasd az elejétől', moreB: 'Több', howH: 'Így működik', how1: 'Koppints egy napra: a térkép megmutatja, hol voltunk.', how2: 'Húzd fel a listát, hogy több napot láss.', how1D: 'Kattints egy napra: a térkép megmutatja, hol voltunk.', how2D: 'Görgesd a jobb oldali listát, hogy több napot láss.', how3: 'Nyomd meg a «Visszatekintés» gombot: a térkép végigköveti az utat.', howOk: 'Értem' });
  Object.assign(T2.de, { allYears: 'Alle' }); Object.assign(T2.en, { allYears: 'All' }); Object.assign(T2.hu, { allYears: 'Mind' });
  Object.assign(T2.de, { liveNear: c => `Gerade bei ${c}`, liveLast: c => `Zuletzt bei ${c}`, liveHere: 'Hier sind wir gerade' });
  Object.assign(T2.en, { liveNear: c => `Right now near ${c}`, liveLast: c => `Last near ${c}`, liveHere: 'This is where we are' });
  Object.assign(T2.hu, { liveNear: c => `Most ${c} közelében`, liveLast: c => `Legutóbb ${c} közelében`, liveHere: 'Itt vagyunk most' });
  Object.assign(T2.de, { peekB: 'Als Gast umschauen', choiceFine: 'Familie und Freunde melden sich mit ihrer E-Mail an. Als Gast siehst du, wo wir sind und was wir öffentlich teilen.', backB: 'Zurück', peekNote: 'Du schaust als Gast', mailLead: 'Gib deine E-Mail ein. Wir schicken dir einen Code.' });
  Object.assign(T2.en, { peekB: 'Look around as a guest', choiceFine: 'Family and friends sign in with their email. As a guest you see where we are and what we share publicly.', backB: 'Back', peekNote: 'You are looking as a guest', mailLead: 'Enter your email. We will send you a code.' });
  Object.assign(T2.hu, { peekB: 'Körülnézek vendégként', choiceFine: 'A család és a barátok az e-mail-címükkel lépnek be. Vendégként azt látod, hol vagyunk, és amit nyilvánosan megosztunk.', backB: 'Vissza', peekNote: 'Vendégként nézelődsz', mailLead: 'Add meg az e-mail-címed. Küldünk egy kódot.' });
  /* PER-48: sign-in is invite only (guest.allow "invited", the default); say so, and who to ask */
  Object.assign(T2.de, { inviteOnly: 'Nur auf Einladung', mailLeadInv: 'Schon dabei? Nimm die E-Mail-Adresse, mit der du eingeladen wurdest. Wir schicken dir einen Code.', askInvite: 'Noch keine Einladung? Frag Severin.', choiceFineInv: 'Nur auf Einladung: Familie und Freunde melden sich mit der E-Mail an, mit der sie eingeladen wurden. Als Gast siehst du, wo wir sind und was wir öffentlich teilen.', noMailInv: 'Keine Mail bekommen? Dann ist diese Adresse nicht eingeladen. Nimm die Adresse, mit der du schon dabei bist, oder frag Severin nach einer Einladung.' });
  Object.assign(T2.en, { inviteOnly: 'Invite only', mailLeadInv: 'Already joined? Use the email address you were invited with. We will send you a code.', askInvite: 'No invite yet? Ask Severin.', choiceFineInv: 'Invite only: family and friends sign in with the email they were invited with. As a guest you see where we are and what we share publicly.', noMailInv: 'No email? Then this address is not invited. Use the address you already joined with, or ask Severin for an invite.' });
  Object.assign(T2.hu, { inviteOnly: 'Csak meghívással', mailLeadInv: 'Már csatlakoztál? Add meg azt az e-mail-címet, amelyre a meghívót kaptad. Küldünk egy kódot.', askInvite: 'Még nincs meghívód? Kérj egyet Severintől.', choiceFineInv: 'Csak meghívással: a család és a barátok azzal az e-mail-címmel lépnek be, amelyre a meghívót kapták. Vendégként azt látod, hol vagyunk, és amit nyilvánosan megosztunk.', noMailInv: 'Nem jött levél? Akkor ez a cím nincs meghívva. Használd azt a címet, amellyel már csatlakoztál, vagy kérj meghívót Severintől.' });
  const uiT = (k, ...a) => { const v = T2[S.lang] && T2[S.lang][k] != null ? T2[S.lang][k] : T2.de[k]; return typeof v === 'function' ? v(...a) : v; };
  const t = (k, ...a) => {
    if (k === 'by') return uiT('by_lc');
    if (k === 'codeBad') return T[S.lang].codeBad;
    const v = T[S.lang][k] != null ? T[S.lang][k] : T.de[k];return typeof v === 'function' ? v(...a) : v;
  };
  const applyStatic = () => {
    $$('#grab,#pkc').forEach(e => e.setAttribute('aria-label', t('grabL')));
    { const sh = $('#scrubHandle'); if (sh) sh.setAttribute('aria-label', t('dayW')); const sc = $('#scrub'); if (sc) sc.setAttribute('aria-label', t('timeline')); }
    document.documentElement.lang = S.lang === 'de' ? 'de-CH' : S.lang;
    if (INDEX && INDEX.title) { document.title = plain(INDEX.title); $('#landing h1').textContent = plain(INDEX.title); }
    $$('[data-i]').forEach(el => { if (!el.classList.contains('bad')) el.textContent = t(el.dataset.i); });
    $$('[data-ip]').forEach(el => { el.placeholder = t(el.dataset.ip); el.setAttribute('aria-label', t(el.dataset.ip)); });
    { const li = $('#lInfo'); if (li) { li.innerHTML = I('info', 22); li.setAttribute('aria-label', uiT('info')); } }
  };

  /* ---------- formatting ---------- */
  const loc = () => S.lang === 'en' ? 'en-GB' : S.lang === 'hu' ? 'hu-HU' : 'de-CH';
  const fd = (d, o) => new Date(d + 'T12:00:00').toLocaleDateString(loc(), o || { day: 'numeric', month: 'short' });
  const ap = s => s.replace(/'/g, '’');
  const nf = (n, o) => ap(n.toLocaleString('de-CH', o));
  const chf = n => 'CHF ' + nf(Math.round(n));
  const chf2 = n => 'CHF ' + nf(n, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const num = n => nf(Math.round(n));
  const deg = v => (Math.round(v) < 0 ? '−' : '') + Math.abs(Math.round(v)) + '°';
  const dayDiff = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 864e5);
  const nDays = (a, b) => dayDiff(a, b) + 1;
  /* f12: ranges through Intl formatRange: '8.–10. Sept. 2023', the long form only when month or year differ */
  const rangeTxt = (a, b) => {
    const A = new Date(a + 'T12:00:00'), B = new Date(b + 'T12:00:00');
    try { return new Intl.DateTimeFormat(loc(), { day: 'numeric', month: 'short', year: 'numeric' }).formatRange(A, B).replace(/[\u2009\u202f\u00a0]/g, ' ').replace(/(\d\.?) – (\d)/, '$1–$2'); }
    catch (e) { return `${fd(a)} – ${fd(b, { day: 'numeric', month: 'short', year: 'numeric' })}`; }
  };
  const wxText = c => c == null ? '' : t('wxCond')[c === 0 ? 0 : c <= 2 ? 1 : c === 3 ? 2 : c <= 48 ? 3 : c <= 57 ? 4 : c <= 67 ? 5 : c <= 77 ? 6 : c <= 82 ? 7 : 8];
  const title = e => clean(S.lang === 'en' && e.title_en ? e.title_en : e.title);
  /* f22: the sample entry of the last day read «heimreise am mrogen.» then an empty paragraph */
  const fixText = s => String(s || '').replace('«heimreise am mrogen.»\n\n', '«Heireis am Morge.»\n').replace('«heimreise am mrogen.»', '«Heireis am Morge.»');
  const body = e => clean(fixText(S.lang === 'en' && e.text_en ? e.text_en : e.text));
  const placeShort = e => clean((e.place || '').split(',')[0]);
  /* town for the "Jetzt" line: the place name from the geocoder can be a terminal or a park */
  const CITIES = [['Bangkok', 13.75, 100.5], ['Phuket', 7.9, 98.4], ['Zürich', 47.37, 8.54], ['Budapest', 47.5, 19.04], ['Hanoi', 21.03, 105.85], ['Ho-Chi-Minh-Stadt', 10.78, 106.7], ['Tokyo', 35.68, 139.69], ['Lima', -12.05, -77.04]];
  const town = e => { const c = e.ll && CITIES.map(([n, la, lo]) => [n, Mini.dist(e.ll, [la, lo])]).sort((a, b) => a[1] - b[1])[0]; return c && c[1] < 80 ? c[0] : plain((e.place || '').split(',')[0]); };
  const daysTo = d => Math.round((new Date(d + 'T12:00:00') - new Date(TODAY + 'T12:00:00')) / 864e5); /* PER-73: was the mockup's frozen 28 Nov 2026 */
  /* local clock of a place (UTC offset from the longitude; the weather service gives the real one where it is needed) */
  const placeNow = (lon, shiftH = 0, offS = null) => {
    const d = new Date(Date.now() + ((offS != null ? offS / 3600 : Math.round(lon / 15)) - shiftH) * 36e5);
    return { hm: d.toISOString().slice(11, 16), day: d.toLocaleDateString(loc(), { timeZone: 'UTC', day: 'numeric', month: 'short' }) };
  };
  /* relative time that shows the exact time when tapped */
  /* the phone's position (api/now, delayed and coarse) counts while the live trip is running and is newer than its last day */
  const phoneNow = () => {
    if (!NOWPOS || !LIVET || (LIVET.to || TODAY) < TODAY) return null;
    const last = LIVET.entries.filter(x => x.ll).slice(-1)[0];
    if (last && last.date && NOWT && new Date(NOWT).toISOString().slice(0, 10) < last.date) return null;
    const near = LIVET.entries.filter(x => x.ll).map(x => [x, Mini.dist(NOWPOS, x.ll)]).sort((a, b) => a[1] - b[1])[0];
    return { ll: NOWPOS, place: near && near[1] < 80 ? near[0].place : `${NOWPOS[0].toFixed(1)}°, ${NOWPOS[1].toFixed(1)}°`, t: NOWT };
  };
  const agoBtn = (rel, exact) => `<button class="ago" data-rel="${esc(rel)}" data-exact="${esc(exact)}">${esc(rel)}</button>`;
  document.addEventListener('click', e => {
    const b = e.target.closest('.ago'); if (!b) return;
    b.textContent = b.textContent === b.dataset.rel ? b.dataset.exact : b.dataset.rel;
  });
  const relAgo = tm => { const m = Math.max(1, Math.round((Date.now() - tm) / 6e4)), A = t('ago'); return m < 60 ? A.m(m) : m < 1440 ? A.h(Math.round(m / 60)) : A.d(Math.round(m / 1440)); };
  const exactAt = tm => new Date(tm).toLocaleString(loc(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + (t('clock') ? ' ' + t('clock') : '');

  /* ---------- sun (NOAA) ---------- */
  function sunTimes(lat, lon, dateStr, tz) {
    const r = Math.PI / 180, [y, m, d] = dateStr.split('-').map(Number);
    const jd = Date.UTC(y, m - 1, d, 12) / 864e5 + 2440587.5, jc = (jd - 2451545) / 36525;
    const L0 = (280.46646 + jc * (36000.76983 + jc * 0.0003032)) % 360;
    const Mn = 357.52911 + jc * (35999.05029 - 0.0001537 * jc);
    const ec = 0.016708634 - jc * (0.000042037 + 0.0000001267 * jc);
    const C = Math.sin(Mn * r) * (1.914602 - jc * (0.004817 + 0.000014 * jc)) + Math.sin(2 * Mn * r) * (0.019993 - 0.000101 * jc) + Math.sin(3 * Mn * r) * 0.000289;
    const om = 125.04 - 1934.136 * jc, app = L0 + C - 0.00569 - 0.00478 * Math.sin(om * r);
    const ob = 23 + (26 + (21.448 - jc * (46.815 + jc * (0.00059 - jc * 0.001813))) / 60) / 60 + 0.00256 * Math.cos(om * r);
    const decl = Math.asin(Math.sin(ob * r) * Math.sin(app * r)) / r;
    const yy = Math.tan(ob * r / 2) ** 2;
    const eq = 4 * (yy * Math.sin(2 * L0 * r) - 2 * ec * Math.sin(Mn * r) + 4 * ec * yy * Math.sin(Mn * r) * Math.cos(2 * L0 * r) - 0.5 * yy * yy * Math.sin(4 * L0 * r) - 1.25 * ec * ec * Math.sin(2 * Mn * r)) / r;
    const cosH = Math.cos(90.833 * r) / (Math.cos(lat * r) * Math.cos(decl * r)) - Math.tan(lat * r) * Math.tan(decl * r);
    if (Math.abs(cosH) > 1) return null;
    const ha = Math.acos(cosH) / r, noon = 720 - 4 * lon - eq, base = Date.UTC(y, m - 1, d);
    const f = min => new Date(base + min * 6e4).toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit', timeZone: tz || 'UTC' });
    return { rise: f(noon - ha * 4), set: f(noon + ha * 4) };
  }
  const CO2 = { flight: 150, plane: 150, car: 90, taxi: 120, bus: 30, train: 15, boat: 120, ferry: 120, motorbike: 70, bike: 0, walk: 0, on_foot: 0 };

  /* ---------- show / hide with a short transition ---------- */
  function showEl(el) { clearTimeout(el._t); el.hidden = false; void el.offsetWidth; el.classList.add('open'); }
  function hideEl(el, done) { el.classList.remove('open'); clearTimeout(el._t); el._t = setTimeout(() => { el.hidden = true; done && done(); }, reduced() ? 0 : 230); }

  /* ---------- history layers: sheets and the gallery close with Back / Escape ---------- */
  const layers = [];
  /* r7.1 a11y: every layer (sheet, lightbox) is a modal dialog: the rest of the page is inert while it is open,
     focus goes to its heading or first control and back to the opener when it closes */
  const BG = ['#panel', '#map', '#ctl', '#owner', '#ourtime', '#landing', '#scrub', '#rdock', '#rstep'];
  const modalOf = () => { const lb = document.getElementById('lb'), sh = document.getElementById('sheet'); return lb && !lb.hidden ? lb : sh && !sh.hidden ? sh : null; };
  function modalOn(rec) {
    const m = modalOf(); if (!m) return; rec.m = m; rec.opener = document.activeElement;
    BG.forEach(q => { const el = document.querySelector(q); if (el && !el.contains(m)) el.inert = true; });
    m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true');
    const h = m.querySelector('h2,h1'); if (h) { if (!h.id) h.id = m.id + '-h'; m.setAttribute('aria-labelledby', h.id); m.removeAttribute('aria-label'); }
    else if (m.id === 'lb') m.setAttribute('aria-label', 'Fotos');
    requestAnimationFrame(() => { if (m.contains(document.activeElement)) return; const f = h || m.querySelector('button,input,[tabindex]'); if (f) { if (f === h) h.tabIndex = -1; f.focus({ preventScroll: true }); } });
  }
  function modalOff(rec) {
    if (layers.length) { const r = layers[layers.length - 1]; if (r.m && !r.m.hidden) { modalOn(r); return; } }
    BG.forEach(q => { const el = document.querySelector(q); if (el) el.inert = false; });
    if (stranger()) { const pn = document.getElementById('panel'); if (pn) pn.inert = true; }
    if (rec && rec.opener && rec.opener.isConnected && !rec.opener.closest('[inert]')) rec.opener.focus({ preventScroll: true });
  }
  const pushLayer = close => { const rec = { close }; layers.push(rec); history.pushState({ layer: layers.length }, ''); setTimeout(() => modalOn(rec), 0); };
  const popLayer = () => { if (layers.length) history.back(); };
  addEventListener('popstate', () => { const r = layers.pop(); if (r) { r.close(); setTimeout(() => modalOff(r), 260); } });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') popLayer(); });

  /* ---------- map ---------- */
  const mapEl = $('#map'), panel = $('#panel');
  const map = await Mini.map(mapEl, {});
  map.createPane('pins').style.zIndex = 590;/* the head marker (marker pane 600) stays on top of the pins */
  /* the live trip as the family sees it: trailing days at home are dropped */
  /* the end date a list shows: the running trip ends where asLive says (its last diary day once the planned end is past),
     so the trip list, Alle Reisen and the trip header agree (PER-59) */
  const tripTo = tr => tr.id === LIVE && LIVET ? LIVET.to : tr.to;
  function asLive(tr) {
    if (tr.id !== LIVE) return tr;
    const e = tr.entries.slice();
    if (e.some(x => x.cc && x.cc !== 'CH')) while (e.length > 1 && e[e.length - 1].cc === 'CH') e.pop();
    /* a trip whose planned end is still ahead keeps running after its last diary day (the phone's position is newer) */
    return { ...tr, entries: e, track: liveTrack(tr.track, e), to: tr.to && tr.to >= TODAY ? tr.to : e[e.length - 1].date };
  }
  /* owner (FERN-36 q9): the running trip shows its GPS track up to the last diary day, never today's points.
     Today's diary stop is joined to the one before with a plain line, so the route still reaches it. */
  function liveTrack(track, e) {
    if (!track) return null;
    const last = e[e.length - 1].date, segs = track.filter(s => s.day && s.day <= last && s.day < TODAY);
    const st = e.filter(x => x.ll), b = st[st.length - 1], a = st[st.length - 2];
    if (b && a && b.date >= TODAY && !segs.some(s => s.day === b.date)) segs.push({ day: b.date, mode: (b.transport && b.transport.mode) || 'car', pts: [a.ll, b.ll] });
    return segs;
  }
  let nameLayer = null, nameReach = -2; /* PER-65 place names; up here so clearOverlays can remove them (PER-75) */
  let OPTS = [], pastLayer = null, TRIP = null, LIVET = null, thread = null, dots = null, planLayer = null, pinLayer = null, haloLayer = null;
  let PV = null, NOWPOS = null, NOWT = 0, LIVEPUB = null, phoneMark = null, buildTicks = () => {};
  let camAnim = 0, camZ = null, camZs = null, camK = -1; /* FERN-36 draft camera; camZs: the zoom of every replay day (PER-49) */
  let replaying = false, replayRaf = 0, started = false, justSignedIn = false, ended = false;
  let mapMode = 'trip'; // trip | plan
  let curIdx = 0, tab = 'days', openIdx = -1, rowEls = [];
  let ignoreUntil = 0, INDEX = null, PLAN = null, PLANFILM = null, ROUTES = null, focusT = 0;

  /* ---------- bottom sheet: three snap points, transform only ---------- */
  let snap = 'mid', sheetTop = 0;
  /* the map controls (and the replay dock) ride on top of the sheet through one CSS variable */
  const setCtlY = v => document.documentElement.style.setProperty('--ctlY', v === '' ? '0px' : v + 'px');
  /* f20: full is capped at header + content + 32 px, never below half the viewport; base = where the panel sits in CSS (translate 0) */
  const snaps = () => {
    const H = innerHeight, base = panel.offsetTop, pb = $('#pbody');
    const need = $('#phead').offsetHeight + (pb.scrollHeight - (parseFloat(pb.style.paddingBottom) || 0)) + 32;
    const full = Math.max(base, Math.round(H - Math.max(need, H * 0.5)));
    return { base, full, mid: Math.max(Math.round(H * 0.46), full), peek: H - peekH() };
  };
  /* how much of the sheet shows at peek: 120 + safe area */
  const safeB = () => { const d = document.createElement('div'); d.style.cssText = 'position:fixed;visibility:hidden;padding-bottom:env(safe-area-inset-bottom)'; document.body.appendChild(d); const v = parseFloat(getComputedStyle(d).paddingBottom) || 0; d.remove(); return v; };
  const peekH = () => { const x = "b"; return ({ b: 120, c: 196, d: 72 }[x] || 120) + safeB(); };
  const sheetH = () => Math.max(0, Math.round(mapEl.getBoundingClientRect().bottom - (sheetTop || panel.getBoundingClientRect().top)));
  function setSnap(name, o = {}) {
    snap = name; document.body.dataset.snap = desktop() ? '' : name;
    if (desktop()) { panel.style.transform = ''; panel.style.removeProperty('--soff'); setCtlY(''); $('#pbody').style.paddingBottom = ''; return; }
    const s = snaps(), top = s[name]; sheetTop = top;
    document.body.classList.remove('drag');
    panel.style.transform = `translateY(${top - s.base}px)`; panel.style.setProperty('--soff', (top - s.base) + 'px'); /* PER-61: the day bar sits at the bottom of the visible sheet */
    setCtlY(top - innerHeight);
    /* room below the last row so that the newest row can sit right under the tabs */
    const room = 0;
    $('#pbody').style.paddingBottom = (top - s.base + 24 + room) + 'px'; /* f06: at most 24 px below the last row */
    if (o.refocus !== false && mapMode === 'trip' && thread && !replaying) {
      if (map.getZoom() >= 11) { clearTimeout(focusT); focusT = setTimeout(() => focusDay(curIdx), 120); }
      else if (openIdx < 0 && started) snapReframe(name);
    }
  }
  const collapse = () => setSnap('mid');
  /* r7 (owner E): when someone pans or pinches the map by hand on a phone, the sheet steps out of the way (down to peek) */
  (function () {
    const out = () => { if (desktop() || snap === 'peek' || !started || stranger()) return; setSnap('peek', { refocus: false }); };
    map.on('dragstart', () => { if (!replaying) out(); });
    map.getContainer().addEventListener('touchstart', e => { if (e.touches.length >= 2) out(); }, { passive: true });
  })();
  /* what the map does when the sheet moves: re-fit on every snap */
  function snapReframe(name) {
    const q = "b";
    { const fr = overviewFrame(); fitB(fr.b, { pads: fr.pads, maxZoom: fr.maxZoom, dur: 0.35 }); }
  }
  (function () {
    const ph = $('#phead');
    let on = false, moved = false, y0 = 0, ty0 = 0, hist = [], from = null;
    const begin = (y, src) => { on = true; moved = false; y0 = y; ty0 = sheetTop - snaps().base; hist = [[y, performance.now()]]; from = src; };
    const drag = y => {
      const dy = y - y0; if (!moved && Math.abs(dy) < 5) return; moved = true;
      const s = snaps(), v = clamp(ty0 + dy, s.full - s.base, s.peek - s.base); document.body.classList.add('drag');
      panel.style.transform = `translateY(${v}px)`; setCtlY(s.base + v - innerHeight);
      hist.push([y, performance.now()]); if (hist.length > 6) hist.shift();
    };
    const end = () => {
      if (!on) return; on = false; document.body.classList.remove('drag');
      const s = snaps(), names = ['full', 'mid', 'peek'];
      if (!moved) { setSnap(from === 'grab' ? (snap === 'mid' ? 'full' : 'mid') : (snap)); return; }
      const last = hist[hist.length - 1], a = hist[0], cur = s.base + clamp(ty0 + (last[0] - y0), s.full - s.base, s.peek - s.base);
      const v = last[1] > a[1] ? (last[0] - a[0]) / (last[1] - a[1]) : 0; /* px per ms, down = positive */
      const goal = cur + v * 220;
      let target = names.reduce((best, n) => Math.abs(s[n] - goal) < Math.abs(s[best] - goal) ? n : best, 'mid');
      const i0 = names.indexOf(snap);
      if (Math.abs(v) > 0.5 && target === snap) target = names[clamp(i0 + (v > 0 ? 1 : -1), 0, 2)];
      setSnap(target);
    };
    ph.addEventListener('pointerdown', e => { if (desktop() || e.target.closest('#tabs,#now,#hint,#acc,#title,button,a')) return; begin(e.clientY, e.target.closest('#grab') ? 'grab' : 'head'); try { ph.setPointerCapture(e.pointerId); } catch (x) {} });
    ph.addEventListener('pointermove', e => { if (on) drag(e.clientY); });
    ph.addEventListener('pointerup', end); ph.addEventListener('pointercancel', end);
    /* from the list: pull down when it is at the top */
    const pb = $('#pbody'); let y1 = 0, pulling = false;
    pb.addEventListener('touchstart', e => { y1 = e.touches[0].clientY; pulling = false; }, { passive: true });
    pb.addEventListener('touchmove', e => {
      if (desktop()) return; const y = e.touches[0].clientY;
      if (!pulling && pb.scrollTop <= 0 && y - y1 > 8) { pulling = true; begin(y1, 'body'); }
      if (pulling) { e.preventDefault(); drag(y); }
    }, { passive: false });
    const endPull = () => { if (pulling) { pulling = false; end(); } };
    pb.addEventListener('touchend', endPull, { passive: true }); pb.addEventListener('touchcancel', endPull, { passive: true });
  })();

  /* ==================== MAP FRAMING (r5): pads, fit, focus, overview frame, day zoom, home leg ==================== */
  function pads() {
    const mr = mapEl.getBoundingClientRect(), pr = panel.getBoundingClientRect();
    if (stranger() && peek) return { tl: [20, 60], br: [20, 110] }; /* PER-19 guest view: the whole map but the bar */
    if (stranger()) {
      /* FERN-37: the free area is what is right of the landing panel (its real edge, not a guessed 560 px), and the dot
         with its 'Zuletzt in' label (about 150 px to the right of the dot) is centred in it, not the dot alone */
      const ln = $('#landing .ln'), lr = ln ? Math.round(ln.getBoundingClientRect().right - mr.left) : 0;
      if (desktop()) return { tl: [Math.max(lr, 480) + 24, 40], br: [24 + 170, 40] };
      /* PER-74 (owner, iPhone with the browser bars): the panel is often taller than the 330 px this assumed and covered
         half the dot; the dot goes in the middle of what is really free above the panel (at least 60 px of it) */
      const lt = ln ? Math.round(mr.bottom - ln.getBoundingClientRect().top) : 330, free = Math.round(mr.height) - lt;
      /* PER-74 (2nd round): the place line hangs about 47 px below the dot and the pulse about 20 px above it, so the pair is
         centred, not the dot alone (28 px more room below than above) */
      return free >= 150 ? { tl: [20, 40], br: [20, lt + 52] } : { tl: [20, 12], br: [20, Math.min(lt + 40, Math.round(mr.height) - 24)] }; /* a short screen: the middle of the strip that is left */
    }
    /* f25: the trip is fitted into the part of the map the reader sees (left of the panel), 64 px around, bottom above the timeline control */
    if (desktop()) return { tl: [64, 100], br: [Math.round(mr.right - pr.left) + 64, 104] };
    return { tl: [28, 100], br: [28, Math.max(30, Math.round(mr.bottom - (sheetTop || pr.top)) + 56)] };
  }
  function fitB(b, o = {}) {
    if (!b) return; const p = o.pads || pads();
    const opt = { paddingTopLeft: p.tl, paddingBottomRight: p.br, maxZoom: o.maxZoom || 9 };
    if (o.fly && !reduced()) map.flyToBounds(b, { ...opt, duration: o.duration || 1 });
    else if (o.dur && !reduced()) map.fitBounds(b, { ...opt, animate: true, duration: o.dur, easeLinearity: 0.1 });
    else map.fitBounds(b, { ...opt, animate: false });
  }
  /* move so that ll lands in the middle of the visible part of the map (the panel covers the rest).
     Near targets glide with setView (pan), far ones or big zoom changes use flyTo, never longer than 1 s. */
  function focusLL(ll, z, o = {}) {
    const p = o.pads || pads(), sz = map.getSize();
    const cx = (p.tl[0] + sz.x - p.br[0]) / 2, cy = (p.tl[1] + sz.y - p.br[1]) / 2;
    const c = map.unproject(map.project(ll, z).subtract([cx - sz.x / 2, cy - sz.y / 2]), z);
    if (reduced() || o.instant) { map.setView(c, z, { animate: false }); return; }
    const cur = map.getZoom(), px = map.project(map.getCenter(), cur).distanceTo(map.project(c, cur));
    if (Math.abs(cur - z) < 0.01 && px < 4) return;
    if (Math.abs(cur - z) < 1 && px < Math.max(sz.x, sz.y) * 1.1) map.setView(c, z, { animate: true, duration: o.near || o.duration || 0.8, easeLinearity: 0.2, noMoveStart: true });
    else map.flyTo(c, z, { duration: o.duration || 0.95, easeLinearity: 0.3 });
  }
  const STREET = () => +13.5;
  /* the home end of a leg that runs off the trip frame (flight from Zurich) */
  function homeLL() {
    if (!thread) return null; const reg = Mini.region(TRIP); if (!reg) return null; const cc = reg.getCenter(), c = [cc.lat, cc.lng];
    const f = thread.info.find(x => x.far); if (!f) return null;
    const a = f.s.pts[0], b = f.s.pts[f.s.pts.length - 1];
    return Mini.dist(a, c) > Mini.dist(b, c) ? a : b;
  }
  /* how the trip overview is framed: stops with sheet padding
     adds the home point to any of them. */
  function overviewFrame() {
    const reg = Mini.region(TRIP), P = pads(), wantHome = false;
    if (!reg) return { b: null, pads: P, maxZoom: 9 };
    let b = reg;
    {
      const stops = TRIP.entries.filter(e => e.ll).map(e => e.ll), area = reg.pad(0.5), near = stops.filter(p => area.contains(p));
      let pts = near.length ? near : stops;
      b = L.latLngBounds(pts);
    }
    const diag = Mini.dist(b.getSouthWest(), b.getNorthEast());
    return { b, pads: desktop() ? P : { tl: [24, 108], br: [24, sheetH() + 16] }, maxZoom: diag < 150 ? 11 : 7 };
  }
  /* how close the map goes when a day opens: same, max 14 */
  function dayPts(i) {
    const e = TRIP.entries[i], pts = []; if (!e) return pts;
    thread.info.forEach(x => { if (x.s.day === e.date && x.s.pts.length > 6 && !isFlight(x.s.mode)) pts.push(...x.s.pts); });
    if (e.ll) pts.push(e.ll); return pts;
  }
  function focusDay(i) {
    const e = TRIP.entries[i];if (!(e && e.ll && mapMode === 'trip')) return;
    const q = "c";
    const b = L.latLngBounds(dayPts(i));
    const p = desktop() ? pads() : { tl: [32, 72], br: [32, sheetH() + 24] };
    const z = map.getBoundsZoom(b, false, L.point(p.tl[0] + p.br[0], p.tl[1] + p.br[1]));
    if (z < 11) focusLL(e.ll, 11, { pads: p, duration: 0.6 }); else focusLL(b.getCenter(), Math.min(z, 14), { pads: p, duration: 0.6 });
  }
  /* FERN-36 draft: the live label sits on the side of the dot that points away from the last stop */
  function labSide(ll) {
    const last = TRIP.entries.filter(x => x.ll).slice(-1)[0]; if (!last) return 'sb';
    const dx = (ll[1] - last.ll[1]) * Math.cos(ll[0] * Math.PI / 180), dy = ll[0] - last.ll[0];
    return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'sr' : 'sl') : (dy > 0 ? 'st' : 'sb');
  }
  const clearOverlays = () => {
    if (phoneMark && phoneMark._lk) phoneMark._lk.remove(); [planLayer, pinLayer, haloLayer, pastLayer, planMark, phoneMark].forEach(l => l && l.remove()); planMark = phoneMark = null; planLayer = pinLayer = haloLayer = pastLayer = null;
    if (thread) { thread.destroy(); thread = null; } if (dots) { dots.remove(); dots = null; }
    if (nameLayer) { nameLayer.remove(); nameLayer = null; } /* PER-75: a trip's place names stayed on the plan and on Alle Reisen */
    clearExtras(); map.setWrap(false);
  };
  /* small overlays that depend on the open day / the trip: home-leg pill, place label, plan notes */
  let homePill = null, dayLabel = null, planNote = null;
  const clearExtras = () => { [homePill, dayLabel, planNote].forEach(m => m && m.remove()); homePill = dayLabel = planNote = null; };

  /* plan: 'a' draws nothing (visited countries only), b = dashed brick route + hollow dots + first/last label, c = dots with country names, d = countries only (+ pill) */
  const cName = cc => { try { return new Intl.DisplayNames([loc()], { type: 'region' }).of(cc); } catch (e) { return cc; } };
  function drawPlan(strong) {
    const g = L.layerGroup().addTo(map), pts = PLAN.map(s => [s.lat, shL(s.lon)]), bg = cssv('--sv-bg');
    const lab = (ll, txt, dx = 8, cls = '', tag = '') => L.marker(ll, { interactive: false, icon: L.divIcon({ className: 'plab' + cls, html: `<span>${tag ? `<b>${esc(tag)}</b> ` : ''}${esc(txt)}</span>`, iconSize: [0, 0], iconAnchor: [-dx, 9] }) }).addTo(g);
    /* PER-154 (owner: "mark the start and end of our world trip better, let me click each day"): the first and last stop are
       big filled dots; every stop has an invisible ring of about 44 px around it that opens it like its row in the list */
    const ends = i => i === 0 || i === pts.length - 1;
    const dotsAt = () => pts.forEach((p, i) => { L.circleMarker(p, ends(i) ? { radius: 6, weight: 2.5, color: bg, fillColor: AC(), fillOpacity: 1, interactive: false } : { radius: 3, weight: 1.5, color: AC(), fillColor: bg, fillOpacity: 1, interactive: false }).addTo(g);
      L.circleMarker(p, { radius: 14, stroke: false, fillOpacity: 0, interactive: true, bubblingMouseEvents: false }).on('click', () => planPick(i)).addTo(g); });
    const lines = (st) => { for (let i = 1; i < pts.length; i++) { const far = Mini.dist(pts[i - 1], pts[i]) > 400; L.polyline(far ? Mini.arc(pts[i - 1], pts[i], 0.12, 30) : [pts[i - 1], pts[i]], { color: AC(), interactive: false, ...st }).addTo(g); } };
    if (strong) {
      const q = "b";
      {
        lines({ weight: 2, opacity: 0.9, dashArray: '4 6' }); dotsAt();
        /* r7: one name per country (its first stop) plus the last stop; names that would overlap hide (declutter on zoom).
           PER-154 (owner: "when zooming, show the places we visit with names"): every stop gets its name; the country
           names come first, then the longer stays, so zoomed out it looks as before and zooming in fills in the rest.
           A place we come back to (Bangkok, then Bangkok (Zwischenhalt)) is named once. */
        const named = new Set(), at = i => pts[i][0].toFixed(2) + ',' + pts[i][1].toFixed(2);
        [[0, uiT('planStart')], [pts.length - 1, uiT('planEnd')]].forEach(([i, tag]) => { if (named.has(at(i)) && i) return; named.add(at(i)); lab(pts[i], PLAN[i].n, 11, ' se', tag); });
        let last = ''; const key = new Set(); PLAN.forEach((s2, i) => { if (s2.c !== last || i === PLAN.length - 1) key.add(i); last = s2.c; });
        const order = [...PLAN.keys()].sort((a, b) => key.has(b) - key.has(a) || (key.has(a) ? 0 : (PLAN[b].d || 0) - (PLAN[a].d || 0)) || a - b);
        order.forEach(i => { if (!named.has(at(i))) { named.add(at(i)); lab(pts[i], PLAN[i].n); } });
        /* r7 (owner): the optional places from the old severin.io plan: dashed rings in the warn colour, name with '(offen)' */
        const wc = cssv('--sv-warn');
        OPTS.forEach(o => { const ll = [o.lat, shL(o.lon)];
          L.circleMarker(ll, { radius: 6, weight: 1.5, color: wc, dashArray: '3 2', fillColor: bg, fillOpacity: 1, interactive: true }).on('click', () => planGo(ll, o.n)).addTo(g);
          L.marker(ll, { interactive: false, icon: L.divIcon({ className: 'plab opt', html: `<span>${esc(o.n)}</span>`, iconSize: [0, 0], iconAnchor: [-10, 9] }) }).addTo(g); });
        setTimeout(declutter, 50);
      }
      return g;
    }
    /* other trips / the plan seen from the live trip */
    const q = "e";
    const st = { weight: 1.3, opacity: 0.45, dashArray: '3 7' };
    lines(st);return g;
  }
  /* r7: hide plan names that overlap an earlier (more important) one; options yield to fixed stops */
  function declutter() {
    if (mapMode !== 'plan') return; const els = [...document.querySelectorAll('.plab span')], keep = [];
    els.sort((a, b) => (a.parentNode.classList.contains('opt') ? 1 : 0) - (b.parentNode.classList.contains('opt') ? 1 : 0));
    els.forEach(el => { el.style.visibility = ''; const r = el.getBoundingClientRect(); const hit = keep.some(k => !(r.right + 4 < k.left || r.left - 4 > k.right || r.bottom + 2 < k.top || r.top - 2 > k.bottom)); if (hit) el.style.visibility = 'hidden'; else keep.push(r); });
  }
  map.on('zoomend moveend', () => { if (mapMode === 'plan') declutter(); });
  /* r7 (owner): tapping a stop in the plan list (or a ring on the map) flies there and marks it for a moment */
  let planMark = null;
  /* PER-154: a stop tapped on the map opens like its row: marked, flown to, its row (dates, days) picked and in view */
  function planPick(i) {
    const b = document.querySelector(`.pgo[data-k="p${i}"]`), s2 = PLAN[i];
    if (!b) return planGo([s2.lat, shL(s2.lon)], s2.n);
    b.click(); b.scrollIntoView({ block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' });
  }
  function planGo(ll, name, tag = '') {
    if (planMark) planMark.remove();
    planMark = L.marker(ll, { interactive: false, zIndexOffset: 1000, icon: L.divIcon({ className: 'pmark', html: `<i></i><span>${tag ? `<b>${esc(tag)}</b> ` : ''}${esc(name)}</span>`, iconSize: [0, 0] }) }).addTo(map);
    if (!desktop() && snap !== 'peek') setSnap('mid', { refocus: false });
    focusLL(ll, 6, { duration: 1 });
  }
  const planVis = () => {
    return;const on = map.getZoom() < 4;if (on && !map.hasLayer(planLayer)) planLayer.addTo(map);if (!on && map.hasLayer(planLayer)) map.removeLayer(planLayer);
  };
  map.on('zoomend', () => { if (!cam.on) planVis(); });

  /* visited countries: this trip (stronger) and every trip in the index (softer); decides which countries count */
  const tripCC = tr => { const l = [...new Set(tr.entries.map(e => e.cc).filter(Boolean))], f = l.filter(c => c !== 'CH'); return f.length ? f : l; };
  const allCC = () => { const a = new Set(); (INDEX ? INDEX.trips : []).forEach(t => (t.countries || []).forEach(c => a.add(c))); return [...a]; };
  function applyVisited() {
    const q = "b", cur = tripCC(TRIP);
    map.setVisited(cur, cur);
  }
  async function showTrip(o = {}) {
    clearOverlays();mapMode = 'trip';ended = false;
    if (socialFor !== TRIP.id) loadSocial();
    map.setMinZoom(1.5);
    applyVisited();
    const n = TRIP.entries.length, play = o.play && !reduced();
    const from = play ? Math.max(0, Math.min(n - 2, o.from || 0)) : 0; /* PER-21: replay only the days that are new */
    thread = Mini.thread(map, TRIP, { start: o.keep ? curIdx : play ? from : n - 1, onStop: stranger() ? null : openFromMap });
    if (openIdx >= 0 && thread) thread.focus(TRIP.entries[openIdx].date);
    if (!o.keep) { const fr = overviewFrame(); fitB(fr.b, { fly: o.fly, pads: fr.pads, maxZoom: fr.maxZoom, duration: o.duration }); }
    if (TRIP.id === LIVE && PLAN) { planLayer = drawPlan(false); planVis(); }
    /* trips already done are solid quiet lines, only the planned trip stays dotted */
    if (ROUTES && !['C', 'D', 'E'].includes(Mini.LOOK)) { pastLayer = L.layerGroup().addTo(map); INDEX.trips.filter(tr => tr.id !== TRIP.id && ROUTES[tr.id] && ROUTES[tr.id].length > 1 && tr.from <= TODAY).forEach(tr => L.polyline(nearPts(ROUTES[tr.id]), (Mini.LOOK ? { weight: 1.25, color: cssv('--sv-line-strong'), opacity: 0.45, dashArray: '1 5', interactive: false, lineCap: 'round', lineJoin: 'round' } : { weight: 1.5, color: cssv('--sv-line-strong'), opacity: 0.9, interactive: false, lineCap: 'round', lineJoin: 'round' })).addTo(pastLayer)); pastLayer.eachLayer(l => l.bringToBack()); }
    { const ph = TRIP.id === LIVE && phoneNow(); if (ph) phoneMark = L.marker(ph.ll, { interactive: false, zIndexOffset: 1100, icon: L.divIcon({ className: 'tmw', html: '<span class="tm-pulse"></span><span class="tm-dot big"></span>' + (Mini.LOOK === 'E' ? '<span class="tm-lab lookE ' + labSide(ph.ll) + '">' + esc(t('liveAgo', Math.max(1, Math.round((Date.now() - ph.t) / 3600000)))) + '</span>' : ''), iconSize: [10, 10], iconAnchor: [5, 5] }) }).addTo(map);
      if (ph && Mini.LOOK === 'E') { const last = TRIP.entries.filter(x => x.ll).slice(-1)[0]; if (last) L.polyline([last.ll, ph.ll], { color: cssv('--sv-accent') || '#c33', weight: 2, opacity: 0.8, dashArray: '2 6', lineCap: 'round', interactive: false }).addTo(phoneMark._lk = L.layerGroup().addTo(map)); } }
    homePillUpdate();
    pinSig = '';renderPins(); renderNames(); requestAnimationFrame(() => typeof declutter === 'function' && declutter());
    setPlayIcon(false);
    if (o.keep) return;
    if (play) { updateDayUI(from, true); if (o.fly) setTimeout(() => { if (started && thread && mapMode === 'trip' && !replaying) replay(from); }, 1150); else replay(from); }
    else updateDayUI(n - 1, true);
  }
  function showPlan(o = {}) {
    clearOverlays(); mapMode = 'plan';
    map.setMinZoom(1);
    const ccs = [...new Set(PLAN.map(s => s.c))];
    map.setVisited(ccs, allCC(), null); map.setWrap(true);
    planLayer = drawPlan(true);
    /* f01: the plan is framed on its stops (sheet padding, max zoom 3); with no stops the world at zoom 1.5 */
    if (!o.keep) {
      const pts = PLAN.map(s => [s.lat, shL(s.lon)]);
      if (pts.length) fitB(L.latLngBounds(pts), { maxZoom: 3, fly: o.fly, pads: desktop() ? pads() : { tl: [24, 72], br: [96, sheetH() + 16] } }); /* br 96: room for the names right of the last stops */
      else map.setView([20, 10], 1.5, { animate: false });
    }
    $('#planPill').hidden = true;
    renderPins();
  }

  /* ==================== PHOTO PINS (r5): overview pins, pin and head, pin shape ==================== */
  const isVid = m => m.type === 'video' || /\.(mp4|mov|m4v|webm)$/i.test(m.src || '');
  const flatMedia = us => us.flatMap(u => (u.e.media || []).map(m => ({ src: m.src, caption: us.length > 1 ? `${fd(u.e.date)}, ${m.caption || ''}` : m.caption, vid: isVid(m) })));
  /* pins: none at country zoom, small ones in between, full size when the street map shows.
     Rebuilt only when the clusters change (not on every zoom step). */
  let pinSig = '';
  function pinLook(small) {
    let sz = small ? 30 : 46, shape = 'round', badge = true;
    sz = 40;
    sz = small ? 30 : 36;shape = 'sq';
    return { sz, shape, badge };
  }
  function renderPins() { if (Mini.LOOK === 'D') { if (pinLayer) { pinLayer.remove(); pinLayer = null; } return; }
    const drop = () => { if (pinLayer) { pinLayer.remove(); pinLayer = null; } pinSig = ''; if (thread) thread.hideHead(false); };
    const z = map.getZoom();
    /* FERN-36 draft: in E the photo pins appear only when the day stops are at least 70 px apart, so a pin never lands on another stop */
    const stopGap = () => { const P = TRIP.entries.filter(e => e.ll).map(e => map.latLngToContainerPoint(e.ll)); let g = Infinity; for (let i = 1; i < P.length; i++) g = Math.min(g, P[i].distanceTo(P[i - 1])); return g; };
    const pinMin = Mini.LOOK && TRIP && stopGap() < 70 ? 99 : +7;
    if (mapMode !== 'trip' || !TRIP || !thread || !started || stranger() || z < pinMin) return drop();
    const small = z < 10.5, street = z >= 12, look = pinLook(small), sz = look.sz, hl = thread.headLatLng();
    const us = TRIP.entries.map((e, i) => ({ e, i, ll: e.ll })).filter(u => u.ll && (u.e.media || []).length);
    const gap = look.shape === 'chip' ? 36 : 56, cl = [];
    us.forEach(u => {
      const pt = map.latLngToContainerPoint(u.ll);
      const hit = gap ? cl.find(c => c.pt.distanceTo(pt) < gap) : null;
      if (hit) hit.us.push(u); else cl.push({ pt, us: [u], true: pt });
    });
    const hp = map.latLngToContainerPoint(hl);
    const mergeIdx = Mini.LOOK ? -1 /* FERN-36 draft: the pin always stands above its stop, so it never covers the day number */ : c0merge();
    function c0merge() { return cl.findIndex(c => c.us.some(u => Mini.dist(u.ll, [hl.lat, hl.lng]) < 0.05)); }
    const sig = cl.map(c => c.us.map(u => u.i).join('.')).join('|') + (small ? 's' : street ? 'L' + Math.round(z) : 'm') + '/' + mergeIdx + ('');
    if (sig === pinSig && pinLayer) return;
    drop();pinSig = sig;pinLayer = L.layerGroup().addTo(map);
    const leader = (a, b) => L.polyline([map.containerPointToLatLng(a), map.containerPointToLatLng(b)], { pane: 'pins', color: cssv('--line2'), weight: 1, opacity: 1, interactive: false }).addTo(pinLayer);
    cl.forEach((c, ci) => {
      /* street zoom: days at the same place fan out instead of stacking */
      const parts = [c.us];
      const rad = Math.max(48, 62 / (2 * Math.sin(Math.PI / Math.max(2, parts.length))));
      parts.forEach((us2, k) => {
        let pt = c.pt;
        if (parts.length > 1) { const a = 2 * Math.PI * k / parts.length - Math.PI / 2; pt = c.pt.add([Math.cos(a) * rad, Math.sin(a) * rad]); }
        let merged = false;
        if (ci === mergeIdx) { merged = true; pt = hp; }
        else if (c.lead) leader(c.true, pt);
        const media = flatMedia(us2), best = us2.reduce((m, u) => likeCount(u.e) > likeCount(m.e) ? u : m, us2[0]), m0 = best.e.media.find(x => !isVid(x)) || best.e.media[0];
        const psz = merged ? 48 : sz, cnt = media.length, cur = us2.some(u => u.i === curIdx);
        const badge = look.badge && cnt > 1 ? `<b>${cnt}</b>` : '';
        const html = look.shape === 'chip' ? `<span class="pin chip${cur ? ' cur' : ''}" data-d="${us2.map(u => u.i).join(',')}">${I('camera', 14, 1.9)}<em>${cnt}</em></span>`
          : `<span class="pin${look.shape === 'sq' ? ' sq' : ''}${small ? ' sm' : ''}${cur ? ' cur' : ''}${merged ? ' merged' : ''}" style="--ps:${psz}px" data-d="${us2.map(u => u.i).join(',')}"><img${FI} width="${psz}" height="${psz}" decoding="async" alt="" src="${Mini.img(m0.src, 160)}">${badge}${isVid(m0) ? `<i>${I('play', 12, 2.4)}</i>` : ''}</span>`;
        const icon = look.shape === 'chip' ? L.divIcon({ className: 'pinw', html, iconSize: [48, 28], iconAnchor: [24, 52] })
          : L.divIcon({ className: 'pinw', html, iconSize: [psz, psz], iconAnchor: merged ? [psz / 2, psz / 2] : [psz / 2, psz + 24] });
        L.marker(map.containerPointToLatLng(pt), { pane: 'pins', icon, bubblingMouseEvents: false, keyboard: false })
          .addTo(pinLayer).on('click', ev => { const el = ev.target.getElement(); lightbox(media, 0, el && (el.querySelector('.pin') || el)); });
      });
    });
    thread.hideHead(mergeIdx >= 0);
  }
  map.on('zoomend', () => { if (!replaying) renderPins(); });
  /* PER-65 (owner): the names of the places we stayed, one per place (Budapest once, however many days there), beside its
     first stop. A name shows once the head has reached that place, so the replay names each place as it gets there;
     the place of the current day is stronger. Not for visitors (the same rule as the photo pins). */
  /* a spot inside a big city (a mall, a station) counts as the city; 25 km, not the 80 of town(), so Luzern stays Luzern */
  const stayName = e => { const c = CITIES.map(([n, la, lo]) => [n, Mini.dist(e.ll, [la, lo])]).sort((a, b) => a[1] - b[1])[0]; return c && c[1] < 25 ? c[0] : plain((e.place || '').split(',')[0]); };
  function renderNames() {
    if (nameLayer) { nameLayer.remove(); nameLayer = null; } nameReach = -2;
    if (mapMode !== 'trip' || !TRIP || !thread || !started || stranger() || !Mini.LOOK) return;
    const by = new Map();
    TRIP.entries.forEach((e, i) => { if (!e.ll) return; const nm = stayName(e); if (!nm) return; const k = nm.toLowerCase(); if (by.has(k)) by.get(k).days.push(i); else by.set(k, { nm, ll: e.ll, days: [i] }); });
    nameLayer = L.layerGroup().addTo(map);
    by.forEach(p => L.marker(p.ll, { interactive: false, keyboard: false, zIndexOffset: 850, icon: L.divIcon({ className: 'nlab', html: `<span data-d="${p.days.join(',')}" data-n="${p.days.length}">${esc(p.nm)}</span>`, iconSize: [0, 0], iconAnchor: [0, 0] }) }).addTo(nameLayer));
    markNames(thread.day, true);
  }
  function markNames(x, force) {
    if (!nameLayer) return; const i = Math.round(x), r = replaying || rUI.session ? Math.floor(x + 0.15) : Infinity;
    if (!force && r === nameReach && i === markNames.i) return; nameReach = r; markNames.i = i;
    document.querySelectorAll('.nlab span').forEach(el => { const d = el.dataset.d.split(',').map(Number); el.classList.toggle('later', d[0] > r); el.classList.toggle('cur', d.includes(i)); });
    declutter();
  }
  /* FERN-36 draft: no two day numbers touch. After every zoom/move the numbers are placed by priority (current day, last, first, then in order);
     one that would touch an already placed one is hidden. The live dot hides when it sits on the last stop (the header still says where we are). */
  function declutter() {
    if (!Mini.LOOK) return;
    declutterPlan();
    const els = [...document.querySelectorAll('.stopn')]; if (!els.length) return;
    els.forEach(e => e.classList.remove('dc'));
    const cur = els.findIndex(e => e.classList.contains('cur')), order = [cur, els.length - 1, 0, ...els.keys()].filter((v, i, s) => v >= 0 && s.indexOf(v) === i);
    const placed = [], pad = 3, hit = (a, b) => a.left - pad < b.right && b.left - pad < a.right && a.top - pad < b.bottom && b.top - pad < a.bottom;
    order.forEach(i => { const b = els[i].querySelector('b'); if (!b) return; const r = b.getBoundingClientRect(); if (placed.some(q => hit(r, q))) els[i].classList.add('dc'); else placed.push(r); });
    /* PER-65: place names after the numbers: the current place, then the places with the most days; right of the stop, else left, else hidden */
    { const dl = document.querySelector('.dlab'); if (dl) placed.push(dl.getBoundingClientRect()); }
    /* PER-75: an open day already names its place in the pill; the same name a second time beside it is noise */
    const dlOn = !!document.querySelector('.dlab');
    const twin = el => dlOn && el.classList.contains('cur'); document.querySelectorAll('.nlab span').forEach(el => { if (twin(el)) el.classList.add('dc'); });
    [...document.querySelectorAll('.nlab span')].filter(el => !el.classList.contains('later') && !twin(el))
      .sort((a, b) => b.classList.contains('cur') - a.classList.contains('cur') || b.dataset.n - a.dataset.n)
      .forEach(el => { el.classList.remove('dc', 'sl'); let r = el.getBoundingClientRect();
        if (placed.some(q => hit(r, q))) { el.classList.add('sl'); r = el.getBoundingClientRect(); if (placed.some(q => hit(r, q))) { el.classList.remove('sl'); el.classList.add('dc'); return; } }
        placed.push(r); });
    const pm = phoneMark && phoneMark.getElement(); if (pm) { const d = pm.querySelector('.tm-dot'), last = els[els.length - 1].querySelector('b'); const on = d && last && hit(d.getBoundingClientRect(), last.getBoundingClientRect());
      pm.classList.toggle('dc', !!on); if (phoneMark._lk) phoneMark._lk.eachLayer(l => l.setStyle && l.setStyle({ opacity: on ? 0 : 0.8 })); }
  }
  /* PER-75: the plan's names (one per country, then the open places) hide when they would touch one already placed;
     the r7 comment promised it, but declutter stopped early when there were no day numbers (Bangkok over Ho Chi Minh City) */
  function declutterPlan() {
    const spans = [...document.querySelectorAll('.plab span')]; if (!spans.length) return;
    const placed = [], pad = 2, hit = (a, b) => a.left - pad < b.right && b.left - pad < a.right && a.top - pad < b.bottom && b.top - pad < a.bottom;
    { const pm = document.querySelector('.pmark span'); if (pm) placed.push(pm.getBoundingClientRect()); } /* PER-154: the tapped stop's pill already names it */
    spans.sort((a, b) => a.closest('.plab').classList.contains('opt') - b.closest('.plab').classList.contains('opt'))
      .forEach(el => { el.classList.remove('dc'); const r = el.getBoundingClientRect(); if (placed.some(q => hit(r, q))) el.classList.add('dc'); else placed.push(r); });
  }
  let dcRaf = 0; map.on('zoomend moveend', () => { cancelAnimationFrame(dcRaf); dcRaf = requestAnimationFrame(declutter); });

  /* ==================== REPLAY (r5): constant time per day; progress and control, ending; f21 one active day ==================== */
  const rUI = { x: 0, session: false };
  const rdNo = x => { const n = TRIP.entries.length, i = clamp(Math.round(x), 0, n - 1); return { i: i + 1, n }; };
  function renderReplayBtn() {
    const b = $('#replay'), againOn = ended && !replaying;
    b.classList.toggle('again', againOn && false);
    b.innerHTML = I(replaying ? 'pause' : 'play', 20, 2) + `<span>${esc(replaying ? t('pause') : t('replayL'))}</span>` /* PER-24: words next to the icons */;b.setAttribute('aria-label', replaying ? t('pause') : t('play'));
    $('#again').hidden = !(againOn);$('#again').innerHTML = I('rotate-ccw', 20, 2);$('#again').setAttribute('aria-label', t('againLong'));$('#again').title = t('againLong');
  }
  function setPlayIcon(on) { replaying = on; renderReplayBtn(); }
  /* dock with seek */
  function rSession(on) {
    rUI.session = on; document.body.dataset.rs = on ? "c" : ''; if (!on && typeof rCardShow === 'function') rCardShow(false); if (!on && thread) markNames(thread.day, true); /* r7.2: the card and the small sheet last as long as the replay controls */
    if (on) rUpdate(rUI.x);
  }
  function rUpdate(x) {
    if (!rUI.session || !TRIP) return;const q = "c", n = TRIP.entries.length, r = rdNo(x), e = TRIP.entries[r.i - 1];
    { const f = n > 1 ? x / (n - 1) : 1; $('#rdFill').style.width = f * 100 + '%'; $('#rdHandle').style.left = f * 100 + '%'; $('#rdNo').textContent = dayInTxt(e); { const tr = $('#rdTrack'); tr.setAttribute('aria-valuemin', 1); tr.setAttribute('aria-valuemax', n); tr.setAttribute('aria-valuenow', r.i); tr.setAttribute('aria-valuetext', `${dayInTxt(e)}, ${fd(e.date)}, ${town(e)}`); } }
    const pb = $('#rdPause');if (pb) pb.innerHTML = I(replaying ? 'pause' : 'play', 20, 2);
    const sp = $('#rsPause');if (sp) sp.innerHTML = I(replaying ? 'pause' : 'play', 20, 2);
  }
  function stopReplay() {
    cancelAnimationFrame(camAnim); if (replaying && Mini.LOOK) map.stop();
    cancelAnimationFrame(replayRaf);clearTimeout(replayRaf);if (cam.on) map.fire('moveend');cam.on = false;document.body.classList.remove('replaying');
    if (replaying) { setPlayIcon(false); renderPins(); }
    rUpdate(rUI.x);
  }
  /* f21: the active day is Math.round(x) for the date, the title and the scroll position alike; its row ends up fully below the tabs with 8 px clearance */
  function followList(x, instant) {
    if (tab !== 'days') return;
    const n = TRIP.entries.length, i = clamp(Math.round(x), 0, n - 1), r = rowEls[i]; if (!r) return;
    const pb = $('#pbody'), goal = r.offsetTop - 8;
    if (!instant && followList.i === i) return; followList.i = i;
    ignoreUntil = performance.now() + 900;
    if (instant || reduced()) pb.scrollTop = goal; else pb.scrollTo({ top: goal, behavior: 'smooth' });
  }
  /* the camera eases towards the head (time based, no jumps) once it leaves the middle of the visible map */
  let lastCam = 0;
  function followCamera(ll, bounds, now) {
    const dt = Math.min(64, now - (lastCam || now)); lastCam = now;
    if (!bounds.contains(ll)) return;
    const p = pads(), sz = map.getSize(), pt = map.latLngToContainerPoint(ll);
    const x0 = p.tl[0], y0 = p.tl[1], x1 = sz.x - p.br[0], y1 = sz.y - p.br[1];
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, bw = (x1 - x0) * 0.25, bh = (y1 - y0) * 0.25;
    const dx = Math.abs(pt.x - cx) > bw ? pt.x - cx - Math.sign(pt.x - cx) * bw : 0;
    const dy = Math.abs(pt.y - cy) > bh ? pt.y - cy - Math.sign(pt.y - cy) * bh : 0;
    const k = 1 - Math.exp(-dt / 260);
    if (dx || dy) map.panBy([dx * k, dy * k], { animate: false });
  }
  function closeOpenRow() { if (openIdx >= 0) { closeRow(openIdx); openIdx = -1; renderDayHd(); if (thread) thread.focus(null); renderDayLabel(); } }
  /* r7 (owner: "too fast, flickers through the days"): every day gets the same calm beat. The head travels in the first
     62 % of the beat (eased in and out), then rests at the stop so the day can be read. ~1.5 s per day, flights 1.9 s
     (the camera zooms out for them), whole trip capped at 60 s. */
  const rModel = () => { const E = TRIP.entries, n = E.length, slow = Mini.LOOK ? 2.5 : 1 /* FERN-36 draft: 1x is 0.4 of the old pace */, raw = E.slice(1).map(e => (isFlight(e.transport && e.transport.mode) ? 1900 : 1500) * slow), sum = raw.reduce((a, b) => a + b, 0), f = Math.min(1, 60000 * slow / sum), d = raw.map(x => x * f); return { n, d, T0: d.reduce((a, b) => a + b, 0) }; };
  const ease = u => u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
  const elToX = (el, m) => { let acc = 0; for (let k = 0; k < m.d.length; k++) { if (el < acc + m.d[k]) { const u = Math.min(1, (el - acc) / (m.d[k] * 0.62)); return k + ease(u); } acc += m.d[k]; } return m.n - 1; };
  const xToEl = (x, m) => { let acc = 0; const k0 = Math.floor(x); for (let k = 0; k < k0 && k < m.d.length; k++) acc += m.d[k]; return acc; };
  /* PER-49: the leg whose beat holds replay time el. Not floor(x): x is already k + 1 while the day rests, and the camera
     then left for the next day during the rest, so a day was never seen at its own zoom */
  const elToK = (el, m) => { let acc = 0; for (let k = 0; k < m.d.length; k++) { acc += m.d[k]; if (el < acc) return k; } return m.d.length - 1; };
  /* r7.1 camera (owner: "yanky, not matching the map, jumping around"). One clock drives the line and the camera:
     every frame the camera aims at the head and at a zoom that fits the current leg, both smoothed with a critically
     damped follow (the "lerp" camera of cinematic route animations), applied with setView without animation. No
     flyTo during the replay, no per-day jumps; long legs zoom out on their own because the leg needs more room. */
  const llNear = (i, dir) => { const E = TRIP.entries; for (let j = i; j >= 0 && j < E.length; j += dir) if (E[j].ll) return E[j].ll; return null; };
  function legZooms(fr) {
    const E = TRIP.entries, sz = map.getSize(), p = fr.pads || pads(), room = L.point(p.tl[0] + p.br[0] + 60, p.tl[1] + p.br[1] + 60), zs = [];
    const zMax = 11, zMin = 2.5; /* closer during the replay so streets and towns stay visible (owner, 29 Nov) */
    for (let k = 0; k < E.length - 1; k++) { const a = llNear(k, -1), b = llNear(k + 1, 1); let z = zMax; if (a && b && (a[0] !== b[0] || a[1] !== b[1])) z = map.getBoundsZoom(L.latLngBounds([a, b]), false, room); zs.push(isFinite(z) ? clamp(z, zMin, zMax) : zMax); }
    void sz; return zs;
  }
  /* r7.2 camera (owner: "zittert a bit"). Leaflet rounds every view change to whole pixels, so a damped camera that
     moves less than a pixel per frame steps 0-1-0-1 px and trembles. While the replay runs the map pane is moved with
     sub-pixel CSS transforms instead (same as Leaflet's own drag), the tiles and the route canvas refresh every 350 ms,
     and zoom changes only once per leg as one Leaflet zoom animation (no per-frame zoom). */
  const cam = { on: false, zoomAt: 0, refreshAt: 0, vx: 0, vy: 0 };
  const okLL = ll => ll && isFinite(ll.lat !== undefined ? ll.lat : ll[0]) && isFinite(ll.lng !== undefined ? ll.lng : ll[1]);
  function camTarget(head, z) {
    const p = pads(), off = L.point((p.tl[0] - p.br[0]) / 2, (p.tl[1] - p.br[1]) / 2);
    return map.unproject(map.project(head, z).subtract(off), z);
  }
  function camStep(head, zt, dt, now) {
    if (!okLL(head) || !isFinite(zt)) return; /* a day without a place: hold */
    if (map._animatingZoom) return;
    dt = clamp(dt, 0, 64);
    if (Math.abs(zt - map.getZoom()) > 0.35 && now - cam.zoomAt > 900) { /* one smooth zoom per leg */
      cam.zoomAt = now; cam.vx = cam.vy = 0; map.setView(camTarget(head, zt), zt, { animate: true, duration: 0.8, easeLinearity: 0.2 }); return;
    }
    const p = pads(), sz = map.getSize(), cx = (p.tl[0] + sz.x - p.br[0]) / 2, cy = (p.tl[1] + sz.y - p.br[1]) / 2;
    const pt = map.latLngToContainerPoint(head), dx = pt.x - cx, dy = pt.y - cy;
    /* spring towards the head: smooth start and stop, no overshoot (critically damped, 0.45 s) */
    const w = 4.444444444444445, k = dt / 1000;
    cam.vx += (19.75308641975309 * dx - 8.88888888888889 * cam.vx) * k; cam.vy += (19.75308641975309 * dy - 8.88888888888889 * cam.vy) * k;
    const mx = cam.vx * k, my = cam.vy * k; if (Math.abs(mx) < 0.01 && Math.abs(my) < 0.01) return;
    const pane = map.getPane('mapPane'), pos = L.DomUtil.getPosition(pane);
    L.DomUtil.setPosition(pane, L.point(pos.x - mx, pos.y - my)); map.fire('move');
    if (now - cam.refreshAt > 350) { cam.refreshAt = now; map.fire('moveend'); }
  }

  /* FERN-36 draft camera (owner: "part smooth, then jerky"): one move per day, in step with the line. The camera
     travels while the line travels (same 62 % of the beat, same ease) and rests while the day is shown. A pure pan
     moves the map pane with sub-pixel transforms; a real change of scale is one Leaflet flight. The zoom only
     changes when a day needs it: zoom out when the leg does not fit, zoom in only when it is more than 1.2 steps. */
  function legFrame(k) {
    const E = TRIP.entries, a = llNear(k, -1), b = llNear(k + 1, 1), day = E[k + 1] && E[k + 1].date;
    const pts = (thread ? thread.info : []).filter(x => x.s.day === day).flatMap(x => x.s.pts).concat([a, b].filter(Boolean));
    return pts.length ? L.latLngBounds(pts) : null;
  }
  /* the camera of a leg: the free part of the map, the zoom at which leg i fits, and the centre that puts it there */
  function legRoom() { const p = pads(); return { p, sz: map.getSize(), room: L.point(p.tl[0] + p.br[0] + 60, p.tl[1] + p.br[1] + 60) }; }
  function legFitZ(i, room) { const bb = legFrame(i); const zz = bb ? map.getBoundsZoom(bb, false, room) : NaN; return isFinite(zz) ? clamp(zz, 2.5, 13) : NaN; }
  /* PER-49 (owner: "on a day with a smaller route zoom closer, or further"): every day gets the zoom its own route
     needs, from a walk of a few km (zoom 13) to a long flight. Before, one zoom for the whole trip (the closest at which
     every day fits, max 11) left a third of all days as a dot (Ungarn 2026 day 6, Balatonfüred: 3 % of the map).
     Calm (FERN-36, no zooming in and out for nothing): a day that does not move keeps the zoom it has (zoom 11 after a
     flight); the camera zooms out as soon as a route does not fit, but in only for more than 0.75 steps. */
  function camPlan(room) {
    const zs = []; let cur = NaN;
    for (let k = 0; k < TRIP.entries.length - 1; k++) {
      const bb = legFrame(k); let z = legFitZ(k, room);
      if (!bb || !isFinite(z)) { zs.push(NaN); continue; }
      if (Mini.dist([bb.getSouth(), bb.getWest()], [bb.getNorth(), bb.getEast()]) < 0.3) z = isFinite(cur) && cur >= 9 ? cur : 11; /* stays put */
      else if (isFinite(cur) && z > cur - 0.2 && z < cur + 0.75) z = cur;
      zs.push(z); cur = z;
    }
    return zs;
  }
  function legCenter(b, z, { p, sz }) { const cx = (p.tl[0] + sz.x - p.br[0]) / 2, cy = (p.tl[1] + sz.y - p.br[1]) / 2; return map.unproject(map.project(b.getCenter(), z).subtract([cx - sz.x / 2, cy - sz.y / 2]), z); }
  function camLeg(k, dur) {
    const b = legFrame(k); if (!b) return;
    const lr = legRoom();
    if (camZs === null) camZs = camPlan(lr.room);
    let z = camZs[k]; if (!isFinite(z)) return;
    const cur = map.getZoom(), sz = lr.sz;
    if (Math.abs(z - cur) < 0.05) z = cur;
    const c = legCenter(b, z, lr);
    cancelAnimationFrame(camAnim);
    camZ = z; if (Math.abs(z - cur) > 0.05) { map.flyTo(c, z, { duration: Math.max(0.7, dur / 1000), easeLinearity: 0.25 }); return; }
    if (map.warmTiles) map.warmTiles(c); /* FERN-43: tiles for where the pan ends load during the pan, not after it */
    const pane = map.getPane('mapPane'), from = L.DomUtil.getPosition(pane), d = map.latLngToContainerPoint(c).subtract(sz.divideBy(2));
    if (d.x * d.x + d.y * d.y < 1) return;
    const t0 = performance.now(); let lastR = t0;
    const tick = now => { const u = Math.min(1, (now - t0) / dur); L.DomUtil.setPosition(pane, from.subtract(d.multiplyBy(ease(u)))); map.fire('move');
      if (now - lastR > 350 || u === 1) { lastR = now; map.fire('moveend'); } if (u < 1) camAnim = requestAnimationFrame(tick); };
    camAnim = requestAnimationFrame(tick);
  }
  /* r7.2 (owner): while the replay plays, the sheet steps down to its small size and one calm card above the
     controls shows the day: date and day number, title, place and the day's first photo. Day changes slide the card
     (new day in from the right, 260 ms). Stopping brings the sheet back to where it was. */
  let rcLast = -1, rcSnap = null;
  function rCardShow(on) {
    let el = document.getElementById('rcard');
    if (!el) { el = document.createElement('div'); el.id = 'rcard'; el.setAttribute('aria-live', 'polite'); document.body.appendChild(el); }
    if (on) {
      if (!el.hidden && el.classList.contains('on')) return; rcLast = -1; if (!desktop()) { rcSnap = snap; setSnap('peek', { refocus: false }); }
      const dk = [...document.querySelectorAll('#rdock,#scrub,#rstep')].find(d => d.offsetParent !== null);
      const top = dk ? dk.getBoundingClientRect().top : innerHeight - 200; el.style.bottom = (innerHeight - top + (Mini.LOOK ? 0 : 10)) + 'px';
      if (desktop()) { const pr = document.getElementById('panel').getBoundingClientRect(); el.style.right = (innerWidth - pr.left + 24) + 'px'; el.style.left = 'auto'; }
      el.hidden = false; requestAnimationFrame(() => el.classList.add('on'));
      setTimeout(() => { const d2 = [...document.querySelectorAll('#rdock,#scrub,#rstep')].find(d => d.offsetParent !== null); if (d2) el.style.bottom = (innerHeight - d2.getBoundingClientRect().top + (Mini.LOOK ? 0 : 10)) + 'px'; }, 360);
    } else {
      el.classList.remove('on'); setTimeout(() => { if (!el.classList.contains('on')) el.hidden = true; }, 260);
      if (rcSnap && !desktop()) { setSnap(rcSnap, { refocus: false }); } rcSnap = null;
    }
  }
  /* FERN-36 draft: the day card and the play bar are one panel; the card sits on the bar, same left, same width */
  function rCardDock(el) {
    const dk = [...document.querySelectorAll('#rdock,#scrub,#rstep')].find(d => d.offsetParent !== null || getComputedStyle(d).position === 'fixed' && d.getBoundingClientRect().width > 0);
    if (!dk) return; const r = dk.getBoundingClientRect(); if (!r.width) return;
    el.style.left = r.left + 'px'; el.style.right = 'auto'; el.style.width = r.width + 'px'; el.style.bottom = (innerHeight - r.top) + 'px';
  }
  function rCard(x) {
    const el = document.getElementById('rcard'); if (!el || el.hidden) return;
    if (Mini.LOOK) rCardDock(el);
    const n = TRIP.entries.length, i = clamp(Math.round(x), 0, n - 1); if (i === rcLast) return;
    const dir = i > rcLast ? 1 : -1; rcLast = i; const e = TRIP.entries[i], m = (e.media || []).find(x => !isVid(x));
    const html = `<div class="rc">${m ? `<img alt="" decoding="async" src="${Mini.LOOK ? rcSrc(Mini.img(m.src, 160)) : Mini.img(m.src, 160)}">` : `<span class="rc-ph">${I('map-pin', 20)}</span>`}<div class="rc-t"><small>${esc(dayInTxt(e))} · ${esc(fd(e.date))}</small><b>${title(e)}</b><span>${esc(placeShort(e) || town(e) || '')}</span></div></div>`;
    const old = el.firstElementChild, nw = document.createElement('div'); nw.innerHTML = html; const card = nw.firstElementChild; el.appendChild(card);
    if (old && !reduced() && Mini.LOOK) { /* FERN-36 draft: a calm cross-fade with a small rise, no sideways jump */
      old.style.zIndex = 0; card.style.zIndex = 1;
      const sp = typeof rSpeed === 'number' ? rSpeed : 1; /* faster replay, shorter fade: the old card is gone before the new one is readable */
      old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200 / sp, easing: 'ease-out', fill: 'forwards' }).onfinish = () => old.remove();
      card.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 0, offset: 0.25 }, { opacity: 1, transform: 'none' }], { duration: 480 / sp, easing: 'cubic-bezier(.2,.8,.2,1)' });
    } else if (old && !reduced()) {
      old.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `translateX(${-24 * dir}px)` }], { duration: 220, easing: EASE, fill: 'forwards' }).onfinish = () => old.remove();
      card.animate([{ opacity: 0, transform: `translateX(${24 * dir}px)` }, { opacity: 1, transform: 'none' }], { duration: 260, easing: EASE });
    } else if (old) old.remove();
  }
  /* FERN-36 draft: replay speed 1x / 2x / 4x, a button next to the close button */
  let rSpeed = 1;
  function speedBtns() {
    if (!Mini.LOOK) return;
    [['#rdock', '#rdClose'], ['#scrub', null]].forEach(([host, before]) => {
      const h = $(host); if (!h || $('.rspd', h)) return;
      const b = document.createElement('button'); b.className = 'round rspd'; b.type = 'button';
      b.onclick = e => { e.stopPropagation(); rSpeed = rSpeed === 1 ? 2 : rSpeed === 2 ? 4 : 1; syncSpeed(); };
      if (before && $(before, h)) h.insertBefore(b, $(before, h)); else h.appendChild(b);
    });
    syncSpeed();
  }
  function syncSpeed() { $$('.rspd').forEach(b => { b.textContent = rSpeed + '×'; b.setAttribute('aria-label', t('speedL', rSpeed)); }); }
  function replay(from = 0) {
    if (!thread || mapMode !== 'trip' || reduced()) return;
    if (replaying) { stopReplay(); return; }
    const E = TRIP.entries, n = E.length; if (n < 2) return;
    if (from >= n - 1) from = 0;
    closeOpenRow(); ended = false; speedBtns();
    setPlayIcon(true); rSession(true); renderNow();
    if (pinLayer) { pinLayer.remove(); pinLayer = null; }
    const fr = overviewFrame(), m = rModel(), zs = legZooms(fr); rCardShow(true);
    const far = map.getZoom() > 9.5, fresh = from === 0;
    /* PER-57: from the start the head waits at the start of the line while photos and tiles load (up to 1.2 s), not on stop 1 */
    thread.setDay(Mini.LOOK && fresh && thread.lead > 0 ? -1 : from); updateDayUI(from, true); followList(from, true);

    camK = -2; camZ = null; camZs = null;
    const go = () => {
      const A = Mini.LOOK && from === 0 && thread.lead > 0 ? m.d[0] * 0.8 : 0; /* FERN-36 draft: the replay starts where the line starts: the way to stop 1 */
      let vt = xToEl(from, m) - A, tPrev = performance.now(); let last = performance.now(); /* vt: replay time, runs rSpeed times as fast as the clock */ cam.on = true; cam.vx = cam.vy = 0; cam.zoomAt = 0; document.body.classList.add('replaying');
      const step = now => {
        vt += (now - tPrev) * (Mini.LOOK ? rSpeed : 1); tPrev = now; const el = vt, x = el < 0 ? -1 + ease(1 + el / A) : el < m.T0 ? elToX(el, m) : n - 1, k = x < 0 ? -1 : Math.min(n - 2, Math.floor(x)), f = x - k, x0 = Math.max(0, x);
        const zt = zs[k]; void f; /* each leg has one zoom; the damping makes the change between legs soft */
        thread.setDay(x); if (Mini.LOOK) { const kc = el < 0 ? -1 : elToK(el, m); if (kc !== camK && el < m.T0) { camK = kc; camLeg(kc, Math.max(300, kc < 0 ? -el * 0.9 : m.d[kc] * 0.62 - (el - xToEl(kc, m))) / rSpeed); } } else camStep(thread.headLatLng(), zt, now - last, now); last = now;
        updateDayUI(x0, false); rCard(x0); rUI.x = x0;
        if (el < m.T0) replayRaf = requestAnimationFrame(step); else finishReplay();
      };
      replayRaf = requestAnimationFrame(step);
    };
    if (Mini.LOOK) rPreload().then(() => { if (rUI.session && replaying) go(); }); else go(); /* stopped while loading: do not start */
  }
  /* FERN-36 draft: the photos of the replay card are loaded and decoded before the replay starts (at most 1.2 s wait) */
  /* the server may forbid caching (publish sends no-store), so a preloaded photo is kept in memory as a blob and the card uses that copy */
  const rcBlob = new Map(), rcSrc = u => rcBlob.get(u) || u;
  function rPreload() {
    const urls = [...new Set(TRIP.entries.map(e => { const m = (e.media || []).find(x => !isVid(x)); return m ? Mini.img(m.src, 160) : null; }).filter(Boolean))];
    const one = u => rcBlob.has(u) ? Promise.resolve() : fetch(u).then(r => r.ok ? r.blob() : null).then(b => { if (!b) return; const bu = URL.createObjectURL(b); const im = new Image(); im.src = bu; return (im.decode ? im.decode() : Promise.resolve()).then(() => { rcBlob.set(u, bu); }); }).catch(() => {});
    const all = Promise.all(urls.map(one).concat(rTiles()));
    return Promise.race([all, new Promise(r => setTimeout(r, 1200))]);
  }
  /* FERN-43: the map tiles of every leg's camera view, in leg order, start loading with the photos (the replay waits
     for them within the same 1.2 s); at 4x a leg lasts 0.7 s, too short to fetch new ground on a slow link */
  let rTileImgs = [];
  function rTiles() {
    if (!map.tileUrls || !Mini.LOOK) return [];
    const lr = legRoom(), zs = camPlan(lr.room), urls = new Set();
    for (let k = 0; k < TRIP.entries.length - 1 && urls.size < 300; k++) {
      const b = legFrame(k), z = zs[k]; if (!b || !isFinite(z)) continue;
      map.tileUrls(legCenter(b, z, lr), z).forEach(u => urls.add(u));
    }
    rTileImgs = [...urls].map(u => { const im = new Image(); im.src = u; return im; }); /* kept, so the requests are not dropped */
    return rTileImgs.map(im => new Promise(r => { if (im.complete) r(); else { im.onload = im.onerror = () => r(); } }));
  }
  /* what happens at the end: fit over 700 ms + 'Nochmals abspielen' button beside the fit button,
     c = the play control becomes an outlined 'Nochmals' button and the map stays, d = 'Rueckblick beendet' for 3 s and a replay arrow */
  function finishReplay() {
    cam.on = false;document.body.classList.remove('replaying');map.fire('moveend');
    const n = TRIP.entries.length;ended = true;
    setPlayIcon(false);updateDayUI(n - 1, true);followList(n - 1, true);rSession(false);renderNow();
    const fr = overviewFrame();
    if (!Mini.LOOK) fitB(fr.b, { pads: fr.pads, maxZoom: fr.maxZoom, fly: true, duration: 0.7 }); /* draft: the map stays zoomed in on the last day */
    pulseNewest();
    replayRaf = setTimeout(renderPins, 1200);
  }
  function endMsg() {
    const el = $('#rmsg'); el.textContent = t('replayEnd'); el.hidden = false; void el.offsetWidth; el.classList.add('show');
    clearTimeout(el._t); el._t = setTimeout(() => { el.classList.remove('show'); el._t = setTimeout(() => { el.hidden = true; }, 220); }, 3000);
  }
  $('#replay').onclick = () => { if (ended && !replaying) { replay(0); return; } replay(rUI.x > 0 && rUI.x < TRIP.entries.length - 1 && rUI.session ? rUI.x : 0); };
  $('#again').onclick = () => replay(0);
  document.addEventListener('pointerdown', e => { if (replaying && !e.target.closest('#replay,.rctl,.rspd,#sdPlay')) stopReplay(); }, true);
  /* r7: 'Jetzt' goes to where the travellers are now (the latest known position, the same place the live line and the weather use) */
  $('#here').onclick = () => {
    stopReplay(); const go = () => {
      const e = LIVET && LIVET.entries.filter(x => x.ll).slice(-1)[0];
      /* on a running trip the phone's position (api/now) is newer than the last day */
      const ph = phoneNow(), ll = ph ? ph.ll : e && e.ll; if (!ll) return;
      ignoreUntil = performance.now() + 1500; if (openIdx >= 0) closeOpenRow(); setSnap('peek', { refocus: false }); setTimeout(() => focusLL(ll, 12, { duration: 1.1 }), 60);
    };
    if (TRIP.id !== LIVE || mapMode !== 'trip') { openTrip(LIVE); setTimeout(go, 1300); } else go();
  };
  /* fit button: the whole route */
  $('#fit').onclick = () => {
    if (mapMode !== 'trip') return; stopReplay();
    const pts = thread.info.flatMap(x => x.s.pts).concat(TRIP.entries.filter(e => e.ll).map(e => e.ll));
    fitB(L.latLngBounds(pts), { maxZoom: 8, fly: true });
  };
  /* FERN-36 draft: on desktop the map buttons live in the play bar, one dock at the bottom of the map */
  if (Mini.LOOK && desktop()) { const s = $('#scrub'); s.insertBefore($('#ctl'), s.firstChild); document.documentElement.classList.add('lk-dock'); }
  /* controls */
  (function () {
    const exit = () => { stopReplay(); rSession(false); ended = false; renderReplayBtn(); renderNow(); const fr = overviewFrame(); fitB(fr.b, { pads: fr.pads, maxZoom: fr.maxZoom, fly: true }); };
    const toggle = () => { if (replaying) stopReplay(); else replay(rUI.x); };
    const seek = x => { if (!thread) return; if (replaying) stopReplay(); const n = TRIP.entries.length; x = clamp(x, 0, n - 1); rUI.x = x; thread.setDay(x); updateDayUI(x, false); followList(x, true); const ll = thread.headLatLng(), p = pads(), sz = map.getSize(), pt = map.latLngToContainerPoint(ll); if (pt.x < p.tl[0] || pt.x > sz.x - p.br[0] || pt.y < p.tl[1] || pt.y > sz.y - p.br[1]) map.panTo(ll, { animate: false }); };
    $('#rdPause').onclick = toggle; $('#rsPause').onclick = toggle; $('#rdClose').onclick = exit; $('#rend').onclick = exit;
    $('#rsPrev').onclick = () => { const i = clamp(Math.round(rUI.x) - 1, 0, TRIP.entries.length - 1); stopReplay(); thread.to(i, 450); updateDayUI(i, true); followList(i, true); const e = TRIP.entries[i]; if (e.ll) focusLL(e.ll, map.getZoom()); };
    $('#rsNext').onclick = () => { const i = clamp(Math.round(rUI.x) + 1, 0, TRIP.entries.length - 1); stopReplay(); thread.to(i, 450); updateDayUI(i, true); followList(i, true); const e = TRIP.entries[i]; if (e.ll) focusLL(e.ll, map.getZoom()); };
    const tr = $('#rdTrack'); let drag = false;
    tr.setAttribute('role', 'slider'); tr.tabIndex = 0; tr.setAttribute('aria-label', t('replayL'));
    tr.addEventListener('keydown', e => { const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0; if (!d) return; e.preventDefault(); seek(Math.round(rUI.x) + d); }); const at = e => { const r = tr.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1) * (TRIP.entries.length - 1); };
    tr.addEventListener('pointerdown', e => { drag = true; tr.setPointerCapture(e.pointerId); seek(at(e)); });
    tr.addEventListener('pointermove', e => { if (drag) seek(at(e)); });
    tr.addEventListener('pointerup', () => { drag = false; });
  })();

  /* ---------- selecting a day (scroll = time) ---------- */
  /* FERN-37: one count for the day card, the date line and the replay bar; a day before the trip's start date never gives 0 or less */
  const dayCount = () => Math.max(1, nDays(TRIP.from, TRIP.to));
  const dayNo = e => clamp(nDays(TRIP.from, e.date), 1, dayCount());
  const dayNoTxt = e => t('dayOf', dayNo(e), dayCount());
  /* PER-59: the replay bar and card count calendar days like the header ("10 Tage" and "Tag 10 von 10"), not diary entries */
  const dayInTxt = e => t('dayIn', dayNo(e), dayCount());
  function updateDayUI(x, immediate) {
    const n = TRIP.entries.length, i = clamp(Math.round(x), 0, n - 1);
    rUI.x = x;
    if (i !== curIdx || immediate) {
      curIdx = i;
      rowEls.forEach(r => { const on = +r.dataset.i === i, h = r.querySelector('.rowhead'); r.classList.toggle('cur', on); if (h) { if (on) h.setAttribute('aria-current', 'date'); else h.removeAttribute('aria-current'); } });
      $$('.pin,.pdot').forEach(p => p.classList.toggle('cur', p.dataset.d.split(',').includes(String(i))));
      setDayNo(TRIP.entries[i]);
    }
    const f = n > 1 ? x / (n - 1) : 1;
    $('#scrubFill').style.width = f * 100 + '%'; $('#scrubHandle').style.left = f * 100 + '%';
    { const h = $('#scrubHandle'); h.setAttribute('aria-valuemin', 1); h.setAttribute('aria-valuemax', n); h.setAttribute('aria-valuenow', i + 1); h.setAttribute('aria-valuetext', `${dayInTxt(TRIP.entries[i])}, ${fd(TRIP.entries[i].date)}`); } /* a slider needs its value (axe) */
    markNames(x);
    if (rUI.session) {
      rUpdate(x);
    }
  }
  const rbkHTML = r => `<b>${esc(t('rbk', r.i, r.n))}</b>`;
  /* PER-21: the trip and day the reader looked at last; the next visit opens there */
  function rememberPos(i) { const e = TRIP && TRIP.entries[i]; if (!e || mapMode !== 'trip') return; S.pos = { trip: TRIP.id, date: e.date }; save(); }
  function selectDay(i, scrollList) {
    if (!thread) return;
    stopReplay(); dismissHint(); rememberPos(i);
    thread.to(i, clamp(260 + 150 * Math.abs(i - thread.day), 380, 900), () => {
      pinSig = '';renderPins();
    }); updateDayUI(i, true); focusDay(i); renderDayLabel();
    if (scrollList) { ignoreUntil = performance.now() + 800; setTab('days'); const r = rowEls[i]; if (r) $('#pbody').scrollTo({ top: r.offsetTop, behavior: reduced() ? 'auto' : 'smooth' }); }
  }
  /* PER-69 (owner): a tap on a day number on the map opens that day in the sheet */
  function openFromMap(i) {
    if (!TRIP || !TRIP.entries[i] || mapMode !== 'trip') return;
    stopReplay(); if (!desktop() && snap === 'peek') setSnap('mid', { refocus: false });
    if (tab !== 'days') setTab('days');
    if (openIdx !== i) toggleRow(i);
  }
  function dismissHint() { if (S.hint) { S.hint = false; save(); } $('#hint').hidden = true; $$('.hbub').forEach(x => x.remove()); }
  /* no text, the newest row's date pulses once (600 ms) after the replay; */
  function pulseNewest() {
    return;const b = $('.rd b', rowEls[rowEls.length - 1]);if (!b) return;
    b.classList.remove('pulse1');void b.offsetWidth;b.classList.add('pulse1');
    setTimeout(() => b.classList.remove('pulse1'), 700);
  }
  /* swipe the open day sideways to go to the previous or next day */
  (function () {
    const pb = $('#pbody');let x0 = 0, y0 = 0, ok = false;
    pb.addEventListener('touchstart', e => { ok = openIdx >= 0 && !e.target.closest('.strip,.hrs,input'); x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
    pb.addEventListener('touchend', e => { if (!ok) return; ok = false; const c = e.changedTouches[0], dx = c.clientX - x0, dy = c.clientY - y0;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) { const j = openIdx + (dx < 0 ? 1 : -1); if (j >= 0 && j < TRIP.entries.length) toggleRow(j); } }, { passive: true });
  })();
  /* the day's place name as one label next to the head */
  function renderDayLabel() {
    if (dayLabel) { dayLabel.remove(); dayLabel = null; }
    if (openIdx < 0 || mapMode !== 'trip' || !TRIP.entries[openIdx]) { requestAnimationFrame(declutter); return; }
    const e = TRIP.entries[openIdx]; if (!e.ll) return;
    dayLabel = L.marker(e.ll, { interactive: false, zIndexOffset: 900, icon: L.divIcon({ className: 'dlabw', html: `<span class="dlab">${placeShort(e)}</span>`, iconSize: [0, 0], iconAnchor: [-24, 14] }) }).addTo(map);
    requestAnimationFrame(declutter);
  }
  /* a leg that runs off the trip frame ends in an edge pill 'aus Zuerich'; tap fits both ends */
  function homePillUpdate() {
    if (homePill) { homePill.remove(); homePill = null; }
    if (!thread || mapMode !== 'trip' || stranger()) return;
    const f = thread.farLegs()[0]; if (!f) return;
    const sz = map.getSize(), pts = f.s.pts, inView = p => { const c = map.latLngToContainerPoint(p); return c.x >= 0 && c.x <= sz.x && c.y >= 0 && c.y <= sz.y; };
    /* walk from the end that is inside the frame towards home until the leg leaves the map; the pill sits there */
    const a = pts[0], b = pts[pts.length - 1], from = inView(a) && !inView(b) ? pts.slice() : pts.slice().reverse();
    let hit = null;
    for (let i = 1; i < from.length && !hit; i++) {
      const p0 = map.latLngToContainerPoint(from[i - 1]), p1 = map.latLngToContainerPoint(from[i]);
      if (p1.x < 18 || p1.x > sz.x - 18 || p1.y < 18 || p1.y > sz.y - 18) { for (let k = 0; k <= 20; k++) { const q = p0.add(p1.subtract(p0).multiplyBy(k / 20)); if (q.x < 18 || q.x > sz.x - 18 || q.y < 18 || q.y > sz.y - 18) { hit = q; break; } } }
    }
    if (!hit) return;
    let x = clamp(hit.x, 18, sz.x - 18), y = clamp(hit.y, 18, sz.y - 18), left = x < sz.x / 2;
    { const ot = $('#ourtime'), r = ot && !ot.hidden && ot.getBoundingClientRect(), mr = map.getContainer().getBoundingClientRect(); if (r && r.width && y < r.bottom - mr.top + 10 && x + (left ? 130 : 0) > r.left - mr.left - 10) { x = r.left - mr.left - 10; left = false; } } /* r7.1: never under the clock: it stays at the edge, left of the clock */
    homePill = L.marker(map.containerPointToLatLng(L.point(x, y)), { zIndexOffset: 800, icon: L.divIcon({ className: 'hpw', html: `<button class="hpill" aria-label="${esc(t('fromHome'))}">${I('arrow-left', 14, 2)}<span>${esc(t('fromHome'))}</span></button>`, iconSize: [0, 0], iconAnchor: [left ? -6 : 0, 14] }) }).addTo(map);
    const el = homePill.getElement(); if (el && !left) el.classList.add('r');
    homePill.on('click', () => { const h = homeLL(); const fr = overviewFrame(); if (h) fitB(L.latLngBounds(fr.b.getSouthWest(), fr.b.getNorthEast()).extend(h), { pads: fr.pads, maxZoom: fr.maxZoom, fly: true }); });
  }
  map.on('moveend', () => {
    if (cam.on) return;homePillUpdate();fitVis();
  });
  /* the fit button shows only after the reader zoomed, panned or opened a day, and not while the whole trip is in view */
  let userMoved = false;
  map.on('dragstart zoomstart', () => { if (started && !replaying) userMoved = true; });
  function fitVis() {
    const b = $('#fit');b.classList.remove('gone');return;
    let gone = true;
    if (thread && mapMode === 'trip' && started && !stranger()) {
      const fr = overviewFrame(), view = map.getBounds(), all = fr.b && view.contains(fr.b);
      gone = !((userMoved || openIdx >= 0) && !all);
    }
    b.classList.toggle('gone', gone);
  }

  /* ---------- header ---------- */
  const hasBudget = () => !!(TRIP && TRIP.budget);
  function renderHead() {
    if (['C', 'D', 'E'].includes(Mini.LOOK) && TRIP && TRIP.figures && !$('#tfigs')) { const sp = document.createElement('span'); sp.id = 'tfigs'; sp.setAttribute('aria-hidden', 'true'); const ti = $('#title'); ti.parentNode.insertBefore(sp, ti); const u = TRIP.figures === true ? 'figures/' + TRIP.id + '.svg' : String(TRIP.figures).replace(/^\//, ''); fetch(u).then(r => r.ok ? r.text() : fetch('figures/party-default.svg').then(x => x.text())).then(s => { sp.innerHTML = s; }); }
    document.body.dataset.mode = mapMode;
    const plan = mapMode === 'plan', planTabs = plan && false;
    $('#title').textContent = plan ? t('plan') : TRIP.title;
    if (plan) $('#range').textContent = t('planSub', daysTo('2027-03-01')); else $('#range').innerHTML = tripLine().map((x, i) => `<span class="${i ? 'rs' : 'r1'}">${esc(x)}</span>`).join(' · ');
    $('#dayno').style.display = plan ? 'none' : '';
    if (!plan && TRIP.entries[curIdx]) setDayNo(TRIP.entries[curIdx]);
    $$('#tabs button').forEach(b => {
      const on = b.dataset.t === tab; b.classList.toggle('on', on); b.setAttribute('aria-selected', on);
      b.textContent = planTabs && b.dataset.t === 'days' ? t('stages') : t(b.dataset.t);
      b.hidden = b.dataset.t === 'budget' ? (!hasBudget() || planTabs) : ((planTabs || looking) && b.dataset.t === 'weather');
    });
    placeTabInd();
    { const cv = INDEX && INDEX.trips.find(x => TRIP && x.id === TRIP.id), tc = $('#tcover'); tc.hidden = !(cv && cv.cover && !plan); if (!tc.hidden) tc.src = Mini.img(cv.cover, 160); }
    if (looking) { $('#acc').innerHTML = `${I('log-in', 18)}<span>${esc(t('signInB'))}</span>`; $('#acc').title = t('signInB'); $('#acc').setAttribute('aria-label', t('signInB')); } else {
    { const nm = S.guest ? S.guest.name : myName(), ini = initials(nm); $('#acc').innerHTML = ini ? `<b class="ini" aria-hidden="true">${esc(ini)}</b><span>${esc(nm)}</span>` : `${I('circle-user', 18)}<span>${esc(nm)}</span>`; } $('#acc').title = t('menu'); $('#acc').setAttribute('aria-label', t('menu')); if (Mini.LOOK) { const nm = S.guest ? S.guest.name : myName(); $('#acc').title = nm; $('#acc').setAttribute('aria-label', t('accL', nm)); } }
    $('#hint').hidden = !(S.hint && tab === 'days' && mapMode === 'trip') || false || false; $('#hintT').textContent = t('hintDay'); $('#hintX').innerHTML = I('x', 16, 2); $('#hintX').setAttribute('aria-label', t('hintX'));
    $('#fit').innerHTML = I(Mini.LOOK ? 'scan' : 'globe', 18) + `<span>${esc(t('fit'))}</span>`; $('#fit').title = t('fit'); $('#fit').setAttribute('aria-label', t('fit'));
    { const h = $('#here'); h.innerHTML = I('locate-fixed', 16, 2) + '<span>' + esc(t('nowBtn')) + '</span>'; h.setAttribute('aria-label', t('toHere')); h.title = t('toHere'); h.hidden = mapMode !== 'trip' && mapMode !== 'plan'; }
    $('#planPill').textContent = t('planSoon'); $('#rend').textContent = t('close2'); $('#rmsg').textContent = t('replayEnd');
    $('#rdClose').innerHTML = I('x', 20, 2); $('#rdClose').setAttribute('aria-label', t('close2')); $('#rsPrev').innerHTML = I('skip-back', 20, 2); $('#rsNext').innerHTML = I('skip-forward', 20, 2);
    $('#rsPrev').setAttribute('aria-label', t('prevDay')); $('#rsNext').setAttribute('aria-label', t('nextDay'));
    renderReplayBtn(); renderNow(); fitVis();
    /* header options: map button, chevron, jump row, day header */
    { /* PER-60 (owner pick 1D): the other trips sit on the title (chevron); one clear way to read the trip from day 1 */ let fs = $('#fromStart'); if (!fs) { fs = document.createElement('button'); fs.id = 'fromStart'; fs.type = 'button'; fs.className = 'btn line'; $('#now').after(fs); fs.onclick = readFromStart; }
      fs.innerHTML = I('book-open', 18, 2) + `<span>${esc(uiT('fromStart'))}</span>`; fs.hidden = mapMode !== 'trip' || !TRIP || TRIP.entries.length < 2; }
    { /* PER-147: one film per trip (and one of the planned trip), made on the laptop and synced with the trip; owner pick A: a card with the poster, a play sign and the length */ const f = mapMode === 'plan' ? PLANFILM : mapMode === 'trip' && TRIP && TRIP.film; let fb = $('#filmBtn'); if (!fb) { fb = document.createElement('button'); fb.id = 'filmBtn'; fb.type = 'button'; $('#fromStart').after(fb); fb.onclick = () => { const f = mapMode === 'plan' ? PLANFILM : TRIP && TRIP.film; if (f) openFilm(f); }; }
      fb.hidden = !f;
      if (f) { const u = Api.film(f), k = u.src + '|' + S.lang; if (fb.dataset.k !== k) { fb.dataset.k = k; fb.innerHTML = `<span class="fthumb"${u.poster ? ` style="background-image:url('${esc(u.poster)}')"` : ''}><i>${I('play', 18, 2.4)}</i></span><span class="ftxt"><b>${esc(uiT('film'))}</b><small></small></span>`; const v = document.createElement('video'); v.preload = 'metadata'; v.onloadedmetadata = () => { const d = Math.round(v.duration || 0), sm = $('small', fb); if (d && sm && fb.dataset.k === k) sm.textContent = `${Math.floor(d / 60)}:${String(d % 60).padStart(2, '0')} · ${uiT('filmSub')}`; v.removeAttribute('src'); v.load(); }; v.src = u.src; } } }
    $('#hmap').innerHTML = I('map', 22); $('#hmap').setAttribute('aria-label', t('overview')); $('#pkc').innerHTML = I('chevron-up', 20, 2); $('#grabT').textContent = uiT('moreB');
    { const jn = $('#jumpNew'), E = TRIP ? TRIP.entries : [], last = E[E.length - 1]; if (jn && last && !plan) { jn.innerHTML = `<span><b>${esc(uiT('newest'))}</b> · ${esc(fd(last.date))} · ${title(last)}</span>${I('chevron-down', 18, 2)}`; jn.onclick = () => selectDay(E.length - 1, true); } }
    renderDayHd(); placeHup(); if (!replaying) requestAnimationFrame(snapRows); /* the head changed height: realign the rows */
    dataHead();
  }
  /* PER-60: '24. Aug. – 15. Sept. 2025 · 23 Tage · 214 Fotos · Bangkok, Phuket'; photos and places not for visitors
     (the same rule as the photo pins and place names on the map); places away from home, the two with the most days */
  function tripLine() {
    const E = TRIP.entries, out = [rangeTxt(TRIP.from, TRIP.to), t('nDays', dayCount())], n = E.reduce((a, e) => a + (e.media || []).length, 0);
    if (stranger()) return out;
    if (n) out.push(t('nPhotos', n));
    const by = new Map(), home = CITIES.find(c => c[0] === 'Zürich');
    E.forEach((e, i) => { if (!e.ll || Mini.dist(e.ll, [home[1], home[2]]) < 60) return; const nm = stayName(e); if (!nm) return; const k = nm.toLowerCase(), p = by.get(k) || { nm, i, n: 0 }; p.n++; by.set(k, p); });
    const top = [...by.values()].sort((a, b) => b.n - a.n).slice(0, 2).sort((a, b) => a.i - b.i).map(p => p.nm);
    if (top.length) out.push(top.join(', '));
    return out;
  }
  /* 'Test Leser' -> 'TL', 'Anna' -> 'A' */
  const initials = nm => { const w = String(nm || '').trim().split(/\s+/).filter(Boolean); return w.length ? (w[0][0] + (w.length > 1 ? w[w.length - 1][0] : '')).toUpperCase() : ''; };
  /* open day 1 on the Tage tab; its day header then leads on with the next-day arrow */
  function readFromStart() {
    if (!TRIP || !TRIP.entries.length) return;
    if (tab !== 'days') setTab('days');
    if (!desktop() && snap !== 'full') setSnap('full');
    if (openIdx !== 0) toggleRow(0);
  }
  /* "Tag 22/22" (the right side of the date line); show '22 Tage' instead, through CSS on the second span */
  function setDayNo(e) { $('#dayno').innerHTML = `<span class="d1">${esc(dayNoTxt(e))}</span><span class="d2">${esc(t('nDays', dayCount()))}</span>`; }
  /* the opened day gets its own header (B, D) or a bar under a one-line trip header (C); the other rows step aside */
  function renderDayHd() {
    const el = $('#dayhd'); if (!el) return;
    const on = openIdx >= 0 && tab === 'days' && mapMode === 'trip' && !!TRIP && !!TRIP.entries[openIdx];
    document.body.classList.toggle('dayopen', on); if (!on) { el.innerHTML = ''; $('#daybar').innerHTML = ''; return; }
    const e = TRIP.entries[openIdx], E = TRIP.entries, w = e.weather, nm = (e.media || []).length;
    /* PER-61 (draft 2A): date with weekday and year, the day number, the title, then place, weather and photos as chips */
    const chips = [placeShort(e) ? `<span class="dchip">${I('map-pin', 14, 2)}<span>${esc(placeShort(e))}</span></span>` : '',
      w && w.tempMax != null ? `<span class="dchip">${deg(w.tempMax)}${w.code != null ? ' · ' + esc(wxText(w.code)) : ''}</span>` : '',
      nm ? `<span class="dchip">${esc(t('nPhotos', nm))}</span>` : ''].join('');
    el.innerHTML = `<button type="button" class="dback txt" id="dBack" aria-label="${esc(t('allDaysL'))}">${I('arrow-left', 18, 2)}<span>${esc(t('allDays'))}</span></button>` +
      (`<h2 class="dt"><b>${esc(fd(e.date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }))} · ${esc(dayInTxt(e))}</b><span>${title(e)}</span></h2>`) +
      `<button type="button" class="dnav" id="dShare" aria-label="${esc(t('shareDay'))}">${I('share-2', 20, 2)}</button>` +
      (chips ? `<div class="dchips">${chips}</div>` : '');
    /* PER-61: one bar at the bottom of the panel for the previous and next day, always in view (replaces the arrows up here and the buttons at the end of the day) */
    const go = (id, k, lab, cls) => { const x = E[openIdx + k], d = x ? esc(fd(x.date)) : ''; return `<button type="button" class="btn ${cls}" id="${id}" aria-label="${esc(lab)}${x ? ', ' + d : ''}"${x ? '' : ' disabled'}>${k < 0 ? I('chevron-left', 18, 2) : ''}<span>${d}</span>${k > 0 ? I('chevron-right', 18, 2) : ''}</button>`; };
    $('#daybar').innerHTML = go('dPrev', -1, t('prevDay'), 'line') + `<span class="dbno">${esc(dayInTxt(e))}</span>` + go('dNext', 1, t('nextDay'), 'ink');
    /* r7.1: share one day (the link opens that day; readers still sign in) */
    $('#dShare').onclick = async () => { const url = location.origin + location.pathname + '#' + TRIP.id + '/' + e.date, tt = `${fd(e.date)} · ${plain(e.title || '')}`;
      try { if (navigator.share) { await navigator.share({ title: tt, url }); return; } await navigator.clipboard.writeText(url); shareNote('Link kopiert'); } catch (x) { /* cancelled */ } };
    $('#dBack').onclick = () => toggleRow(openIdx); $('#dPrev').onclick = () => toggleRow(openIdx - 1); $('#dNext').onclick = () => toggleRow(openIdx + 1);
  }
  /* title, dates and live line live at the top of the list and scroll away with it; only the tabs stay */
  let hup = null;
  function placeHup() {
    const pb = $('#pbody'), ph = $('#phead');
    return;
    if (!hup) { hup = document.createElement('div'); hup.id = 'hup'; ['.trow', '.sub', '#now'].forEach(s => hup.appendChild($(s, ph))); }
    if (hup.parentNode !== pb || pb.firstChild !== hup) pb.prepend(hup);
  }
  /* after 48 px of scrolling the header collapses to a 48 px bar; hysteresis so that the height change cannot flip it back */
  (function () {
    const pb = $('#pbody');
    pb.addEventListener('scroll', () => {
      const on = document.body.classList.contains('hcol'), st = pb.scrollTop, room = pb.scrollHeight - pb.clientHeight;
      if (!on && st > 48 && room > 220) document.body.classList.add('hcol'); else if (on && st < 8) document.body.classList.remove('hcol');
    }, { passive: true });
    $('#hmap').onclick = () => setSnap('peek');
  })();
  /* "Jetzt": town, local time, weather (same source as the Wetter tab), how old the position is */
  let nowChip = null;
  async function renderNow() {
    const el = $('#now');
    if (nowChip) { nowChip.remove(); nowChip = null; }
    /* PER-60: a trip that is over has no live line (the date line says when it ended) */
    if (mapMode === 'trip' && TRIP.to && TRIP.to < TODAY) { el.innerHTML = ''; el.style.display = 'none'; return; }
    if (mapMode !== 'trip' || TRIP.id !== LIVE) { el.innerHTML = ''; el.style.display = 'none'; return; }
    el.style.display = '';
    const e = phoneNow() || lastPlaced(TRIP); if (!e) { el.innerHTML = ''; el.style.display = 'none'; return; }
    const ageH = e.t ? (Date.now() - e.t) / 36e5 : DELAY_H;
    /* FERN-36: the real UTC offset from the weather service once known (the same one the clock chip uses), else the longitude guess */
    let tm, ex, exact; const rel = e.t ? relAgo(e.t) : t('ago').h(DELAY_H);
    const clock = () => { const wx = WXD, o = wx && wx.utc_offset_seconds != null ? wx.utc_offset_seconds : null; tm = placeNow(e.ll[1], 0, o); ex = placeNow(e.ll[1], ageH, o); exact = `${ex.hm}${t('clock') ? ' ' + t('clock') : ''}, ${ex.day}`; };
    clock();
    /* two honest lines */
    const line = (c, tp) => {
      clock();
      el.innerHTML = `<span class="l1"><span class="dot"></span>${esc(uiT('lastIn', town(e), '\u0000')).replace('\u0000', agoBtn(rel, exact))}</span><span class="l2">${esc(uiT('localTime', tm.hm, c != null ? deg(tp) + ' ' + wxText(c) : ''))}</span>`;return;
      el.innerHTML = `<span class="dot"></span><b>${t('now')}</b> ${esc(town(e))}, ${tm.hm}` +
      (c != null ? ` <span class="w">${I(Mini.wxIcon(c), 15)}${deg(tp)} ${esc(wxText(c))}</span>` : '') + ` <span class="mut">${agoBtn(rel, exact)}</span>`;
    };
    const w = e.weather, have = WXD;
    if (have && have.current) line(have.current.weather_code, have.current.temperature_2m);
    else { line(w && w.code, w && w.tempMax); if (have === undefined) { const d = await fetchWx(); if (d && d.current && $('#now') === el && TRIP.id === LIVE && mapMode === 'trip') line(d.current.weather_code, d.current.temperature_2m); } }
  }

  /* ==================== MOTION (r5): tab switch, trip open (day switch: CSS + toggleRow, welcome, lightbox and sheets below) ====================
     The variants run on the Web Animations API or CSS transitions. */
  const EASE = 'cubic-bezier(.16,1,.3,1)';
  const fade = (el, kf, ms) => el.animate(kf, { duration: reduced() ? 1 : ms, easing: EASE });
  const TABS = ['days', 'weather', 'budget', 'trips'], scrollMem = {};
  /* run a DOM update with the transition of the current option. kind 'tab' or 'trip'; src = the tapped trip row */
  function swap(update, dir = 1, kind = 'tab', src = null) {
    const pb = $('#pbody'), q = kind === 'trip' ? "b" : "b", mode = "vt";
    if (reduced() || !started) { update(); return; }
    if (kind === 'tab') {
      if (q === 'b') { update(); fade(pb, [{ opacity: 0, transform: `translateX(${dir * 24}px)` }, { opacity: 1, transform: 'none' }], 220); return; }
      if (q === 'c') { update(); fade(pb, [{ opacity: 0 }, { opacity: 1 }], 160); return; }
      if (q === 'd') { update(); return; }
    } else {
      if (q === 'c') { fade(pb, [{ opacity: 1 }, { opacity: 0 }], 150).finished.then(() => { update(); fade(pb, [{ opacity: 0 }, { opacity: 1 }], 150); }); return; }
      if (q === 'd') { update(); return; }
      if (q === 'b' && document.startViewTransition && src) {
        /* shared element: the row's thumbnail and title morph into the header (View Transition, 300 ms) */
        const th = src.querySelector('img'), ti = src.querySelector('b'); if (th) th.style.viewTransitionName = 'trip-thumb'; if (ti) ti.style.viewTransitionName = 'trip-title';
        const vt = document.startViewTransition(() => { if (th) th.style.viewTransitionName = ''; if (ti) ti.style.viewTransitionName = ''; update(); $('#title').style.viewTransitionName = 'trip-title'; $('#tcover').style.viewTransitionName = 'trip-thumb'; });
        vt.finished.finally(() => { $('#title').style.viewTransitionName = ''; $('#tcover').style.viewTransitionName = ''; }); return;
      }
    }
    if (document.startViewTransition) {
      document.documentElement.style.setProperty('--vtd', dir);
      try { document.startViewTransition(update); return; } catch (e) { /* fall through */ }
    }
    update();pb.classList.remove('in-l', 'in-r');void pb.offsetWidth;pb.classList.add(dir > 0 ? 'in-r' : 'in-l');
    setTimeout(() => pb.classList.remove('in-l', 'in-r'), 260);
  }
  /* one underline that slides from tab to tab */
  function placeTabInd() {
    $$('#tabs button').forEach(b => { const sel = b.classList.contains('on'); b.setAttribute('role', 'tab'); b.id = 'tab-' + b.dataset.t; b.setAttribute('aria-selected', sel); b.setAttribute('aria-controls', 'pbody'); b.tabIndex = sel ? 0 : -1; if (sel) { $('#pbody').setAttribute('role', 'tabpanel'); $('#pbody').setAttribute('aria-labelledby', b.id); } });
    const ind = $('#tabInd'), on = $('#tabs button.on'); if (!ind || !on || on.hidden) return;
    ind.style.transform = `translateX(${on.offsetLeft}px)`; ind.style.width = on.offsetWidth + 'px';
  }
  function setTab(tb) {
    if (tb === 'budget' && !hasBudget()) tb = 'days';
    if (tb === 'trips' && mapMode === 'trip') { openTripsSheet(); return; }
    const prev = tab; if (tb === prev && mapMode === 'trip') return; dataLeave = prev;
    if (started) scrollMem[prev] = $('#pbody').scrollTop;
    const dir = TABS.indexOf(tb) >= TABS.indexOf(prev) ? 1 : -1; tab = tb;
    const go = () => {
      renderHead();renderTab();
    };
    const planStay = mapMode === 'plan' && false && tb === 'days';
    if (tb !== 'trips' && mapMode !== 'trip' && !planStay) { showTrip().then(() => swap(go, dir)); return; }
    swap(go, dir);
  }
  $$('#tabs button').forEach(b => b.onclick = () => { setTab(b.dataset.t); b.blur(); });/* f11 */
  $('#tabs').addEventListener('keydown', e => { const bs = $$('#tabs button').filter(b => !b.hidden), i = bs.indexOf(document.activeElement); if (i < 0) return;
    const j = e.key === 'ArrowRight' ? (i + 1) % bs.length : e.key === 'ArrowLeft' ? (i - 1 + bs.length) % bs.length : e.key === 'Home' ? 0 : e.key === 'End' ? bs.length - 1 : -1;
    if (j < 0) return; e.preventDefault(); setTab(bs[j].dataset.t); setTimeout(() => { const b = $(`#tabs [data-t=${bs[j].dataset.t}]`); if (b) b.focus(); }, 30); });
  /* after the content changed: the full snap point follows the content height (f20) and a row starts exactly at the list top (f06) */
  function afterContent() { requestAnimationFrame(() => { if (snap === 'full' && !desktop()) setSnap('full', { refocus: false }); snapRows(); }); }
  function snapRows() {
    if (tab !== 'days' || openIdx >= 0 || !rowEls.length || mapMode !== 'trip') return;
    const pb = $('#pbody'), ord = rowsOrd(); let idx = 0;
    if (pb.scrollTop < ord[0].offsetTop - 1) return; /* the head block above the first row stays reachable */
    for (let i = 0; i < ord.length; i++) { if (ord[i].offsetTop <= pb.scrollTop + 1) idx = i; else break; }
    ignoreUntil = performance.now() + 300; pb.scrollTop = ord[idx].offsetTop;
  }
  function renderTab() {
    const pb = $('#pbody');
    if (mapMode === 'plan' && (tab === 'plan')) renderPlanBody();
    else if (tab === 'days') renderDays(); else if (tab === 'weather') renderWeather(); else if (tab === 'budget') renderBudget(); else renderTrips();
    if (tab !== 'days') pb.scrollTop = scrollMem[tab] || 0;
    pb.classList.toggle('snapy', tab === 'days' && openIdx < 0);
    afterContent(); dataMapTab();
  }

  /* ---------- days (logbook) ---------- */
  const isNew = e => TRIP.id === LIVE && e.date > LAST_VISIT && !S.seen[e.id] && !S.synced;/* f07: a finished sync clears every marker */
  /* ==================== r7.2 PERFORMANCE: cache and preload images ====================
     - sw.js keeps photos, figures and map tiles in a local cache (cache first) and data network-first.
     - pre(): a small queue (3 at a time, idle time first) that loads and decodes images before they are needed:
       the open day's photos at 480, the next and previous day's first photos, every day's first photo at 160 for
       the list, the day card and the replay; the lightbox decodes its neighbours.
     - saveData / slow connections only get the 160 px pictures. */
  /* a sandboxed page (orch publish serves apps without same-origin) throws on merely reading navigator.serviceWorker */
  const SW = (() => { try { return navigator.serviceWorker || null; } catch (e) { return null; } })();
  if (SW) SW.register('sw.js').catch(() => {});
  const PRE = new Set(), preQ = [];let preRun = 0;
  const slowNet = () => { const c = navigator.connection; return !!(c && (c.saveData || /2g/.test(c.effectiveType || ''))); };
  function pre(urls, high) {
    const fresh = urls.filter(u => u && !PRE.has(u)); fresh.forEach(u => PRE.add(u));
    if (high) preQ.unshift(...fresh); else preQ.push(...fresh); /* high: in the given order, ahead of the rest */
    pump();
  }
  /* run fn when the browser is idle (at the latest after ms) */
  const idle = (fn, ms = 2000) => window.requestIdleCallback ? requestIdleCallback(() => fn(), { timeout: ms }) : setTimeout(fn, 0);
  function pump() {
    while (preRun < 2 && preQ.length) {
      const u = preQ.shift(); preRun++;
      const im = new Image(); im.decoding = 'async';
      const done = () => { preRun--; idle(pump); };
      im.onload = () => { (im.decode ? im.decode() : Promise.resolve()).catch(() => {}).then(done); }; im.onerror = done; im.src = u;
    }
  }
  const firstPics = (from, to, w) => TRIP.entries.slice(Math.max(0, from), Math.max(0, to)).map(e => (e.media || []).find(m => !isVid(m))).filter(Boolean).map(m => Mini.img(m.src, w));
  function preDay(i) {
    if (!TRIP || i < 0) return; const E = TRIP.entries, e = E[i]; if (!e) return; const w = slowNet() ? 160 : 480;
    /* order: this day's first photo, the neighbours' first photos (for prev/next and swipe), then the rest of this day */
    const mine = (e.media || []).filter(m => !isVid(m)).slice(0, 9).map(m => Mini.img(m.src, w));
    pre(mine.slice(0, 1).concat(firstPics(i + 1, i + 2, w), firstPics(i - 1, i, w), mine.slice(1)), true);
  }
  function preTrip() {
    if (!TRIP) return; pre(firstPics(0, TRIP.entries.length, 160));
    if (SW && SW.controller && !slowNet())
      idle(() => SW.controller && SW.controller.postMessage({ warm: firstPics(0, TRIP.entries.length, 480) }), 2000);
  }
  function renderDays(keepScroll) {
    setTimeout(() => idle(preTrip, 4000), 2500);
    const pb = $('#pbody'), st = pb.scrollTop, E = TRIP.entries;
    pb.innerHTML = E.map((e, i) => rowHTML(e, i)).join('');
    rowEls = $$('.row', pb);placeHup();
    $$('.rowhead', pb).forEach(h => h.onclick = () => toggleRow(+h.closest('.row').dataset.i));
    if (openIdx >= 0 && E[openIdx]) fillRow(openIdx, true);
    updateDayUI(curIdx, true);
    ignoreUntil = performance.now() + 300;
    if (keepScroll) pb.scrollTop = st; else pb.scrollTop = scrollMem.days != null ? scrollMem.days : 0;
    pb.classList.toggle('snapy', openIdx < 0);snapRows();
    /* a small bubble on the newest row; gone after the first tap or 6 s */
    clearTimeout(bubT);$$('.hbub', pb).forEach(x => x.remove());
  }
  let bubT = 0;
  /* ---- day list helpers: order, weather icons, quote line ---- */
  const rowsOrd = () => rowEls.slice().reverse();/* visual top to bottom */
  const wxIdx = c => c == null ? -1 : c === 0 ? 0 : c <= 2 ? 1 : c === 3 ? 2 : c <= 48 ? 3 : c <= 57 ? 4 : c <= 67 ? 5 : c <= 77 ? 6 : c <= 82 ? 7 : 8;
  let wxCommon = { id: '', k: -1 };
  const commonWx = () => {
    if (wxCommon.id !== TRIP.id) { const m = {}; TRIP.entries.forEach(e => { const k = e.weather ? wxIdx(e.weather.code) : -1; if (k >= 0) m[k] = (m[k] || 0) + 1; }); const b = Object.keys(m).sort((a, c) => m[c] - m[a])[0]; wxCommon = { id: TRIP.id, k: b == null ? -1 : +b }; }
    return wxCommon.k;
  };
  const splitQuote = e => { const raw = plain(fixText(S.lang === 'en' && e.text_en ? e.text_en : e.text)), m = /^«([^»]*)»\s*/.exec(raw); return m ? { q: m[1].trim(), rest: raw.slice(m[0].length) } : { q: '', rest: raw }; };
  const normT = s => String(s).toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();
  const likeTitle = (q, ti) => { const a = normT(q), b = normT(ti); if (!a || !b || a === b || a.includes(b) || b.includes(a)) return true; const A = new Set(a.split(' ')), B = b.split(' '); return B.filter(x => A.has(x)).length / Math.max(A.size, B.length) >= 0.6; };
  const rawTitle = e => plain(S.lang === 'en' && e.title_en ? e.title_en : e.title);
  const sentence = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
  /* the quote line is dropped when it repeats the title */
  const txtHTML = e => {
    const { q, rest } = splitQuote(e);if (!q) return body(e);
    return likeTitle(q, rawTitle(e)) ? esc(rest) : body(e);
    return esc(rest);
  };
  function rowHTML(e, i) {
    const w = Mini.weather(e.weather), tmode = e.transport && e.transport.mode, cost = Mini.dayCost(e), n = (e.media || []).length;
    const d = new Date(e.date + 'T12:00:00');
    let wxh = w ? I(Mini.wxIcon(e.weather.code), 16) + deg(e.weather.tempMax) : '';
    if (w) { /* temperature only, icon when the day differs from the trip's usual condition */
      const wc = e.weather, odd = wxIdx(wc.code) !== commonWx(), ext = wc.code >= 95 || wc.precipitation > 30 || wc.tempMax >= 35;
      wxh = (odd ? wxh : deg(wc.tempMax));
    }
    const nw = isNew(e) ? `<i class="new${' tag'}" title="${esc(t('newDot'))}" aria-label="${esc(t('newDot'))}">${esc(uiT('neu'))}</i>` : '';
    const qs = '', qsub = '';
    const rn = `<span class="rn rn-place"><span class="rp">${placeShort(e)}</span></span><span class="rn rn-meta"><span class="wx">${wxh}</span><span class="tr">${tmode ? I(Mini.modeIcon(tmode), 16) : ''}</span><span class="ch">${cost ? chf2(cost) : ''}</span><span class="ph"${n ? ` aria-label="${esc(t('nPhotos', n))}"` : ''}>${n ? I('camera', 14, 1.9) + t('nPhotos', n) : ''}</span></span>`;
    return `<article class="row" id="d${i}" data-i="${i}" style="--i:${i}"><button class="rowhead" aria-expanded="false">
      <span class="rd"><b>${d.getDate()}</b><small>${esc(d.toLocaleDateString(loc(), { month: 'short' }).replace('.', ''))}</small></span>
      <span class="rm"><span class="rt"><span>${title(e)}</span>${nw}</span>${qsub}
      ${rn}</span>
    </button><div class="rowbody"><div class="in"><div class="pad"></div></div></div></article>`;
  }
  /* keeps the opened day just below the header while the rows above and below animate */
  let alignRaf = 0;
  function alignRow(r, ms) {
    cancelAnimationFrame(alignRaf); const pb = $('#pbody'), t0 = performance.now();
    ignoreUntil = t0 + ms + 150;
    if (reduced()) { pb.scrollTop = r.offsetTop; const again = () => { pb.scrollTop = r.offsetTop; }; requestAnimationFrame(() => requestAnimationFrame(() => { again(); setTimeout(again, 120); })); return; } /* the day body opens a frame later */
    let stop = false; const halt = () => { stop = true; }; pb.addEventListener('pointerdown', halt, { once: true }); pb.addEventListener('wheel', halt, { once: true, passive: true });
    const step = now => {
      if (stop) { ignoreUntil = 0; return; }
      /* PER-59: a goal below the end of the list could never be reached, and the loop then pulled every later scroll
         back to the top of the day (its last buttons stayed cut off on a phone); never past the end, never longer than 1.5 s */
      if (now - t0 > ms + 1500) return;
      const goal = Math.min(r.offsetTop, pb.scrollHeight - pb.clientHeight), d = goal - pb.scrollTop;
      pb.scrollTop += Math.abs(d) < 1 ? d : d * 0.22;
      if (now - t0 < ms || Math.abs(d) > 1) alignRaf = requestAnimationFrame(step);
    };
    alignRaf = requestAnimationFrame(step);
  }
  /* with a day open the track of that day is the focus; how the day view changes (CSS per option, map duration here) */
  function toggleRow(i) {
    const was = openIdx;if (was >= 0) closeRow(was);
    dismissHint();const pb = $('#pbody');pb.classList.remove('snapy');
    if (was === i) { openIdx = -1; renderDayHd(); if (thread) thread.focus(null); renderDayLabel(); pb.classList.add('snapy'); fitVis(); setTimeout(afterContent, 300); return; }
    openIdx = i;$('.pad', rowEls[i]).style.setProperty('--sx', (was >= 0 && i < was ? -32 : 32) + 'px');
    fillRow(i);renderDayHd();if (thread) thread.focus(TRIP.entries[i].date);selectDay(i, false);fitVis();
    const e = TRIP.entries[i];if (!S.seen[e.id]) { S.seen[e.id] = 1; save(); const dot = $('#d' + i + ' .new'); dot && dot.remove(); }
    const go = () => alignRow(rowEls[i], 340);
    go();
    setTimeout(() => { if (snap === 'full' && !desktop()) setSnap('full', { refocus: false }); }, 360);
  }
  function closeRow(i) {
    const r = rowEls[i]; if (!r) return; r.classList.remove('open'); $('.rowhead', r).setAttribute('aria-expanded', 'false');
    setTimeout(() => { if (!r.classList.contains('open')) $('.pad', r).innerHTML = ''; }, 300);
  }
  /* the media of a day for the lightbox: caption, meta line (date, time, place; the time is a stand-in, the data has none) and the entry's position */
  const mediaList = i => { const e = TRIP.entries[i]; return (e.media || []).map(m => ({ src: m.src, caption: m.caption, vid: isVid(m), meta: `${fd(e.date)}${e.time ? ', ' + e.time : ''} · ${placeShort(e)}`, ll: e.ll })); };
  function fillRow(i, instant) {
    preDay(i);
    const e = TRIP.entries[i], r = rowEls[i]; if (!r) return; const bd = $('.pad', r);
    $('.rowhead', r).setAttribute('aria-expanded', 'true');
    const media = mediaList(i);
    let h = '';
    /* PER-61 (draft 2B): a mosaic of the day above the text, one big photo and up to two small ones; the last small one
       says how many more there are, every tile opens the viewer with all photos of the day */
    const pb1 = (m, k, w, hh, sz, more) => `<button data-k="${k}" aria-label="${m.vid ? t('video') : t('photo')} ${k + 1} ${t('openIt')}${more ? ', ' + esc(t('nPhotos', media.length)) : ''}">${m.vid ? `<video class="fi ld" width="${w}" height="${hh}" preload="metadata" muted playsinline src="${esc(Api.video(m.src))}#t=0.1"></video>` : `<img${FI} width="${w}" height="${hh}" ${k === 0 ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async" srcset="${Mini.srcset(m.src)}" sizes="${sz}" src="${Mini.img(m.src, 480)}" alt="">`}${m.vid && !more ? `<i class="vp">${I('play', 14, 2.4)}</i>` : ''}${more ? `<i class="more">+${more}</i>` : ''}</button>`;
    if (media.length) {
      const n = Math.min(media.length, 3);
      h += `<div class="mosaic m${n}">${media.slice(0, n).map((m, k) => pb1(m, k, k ? 240 : 480, k ? 240 : 360, k ? '33vw' : n > 1 ? '66vw' : '100vw', k === 2 && media.length > 3 ? media.length - 3 : 0)).join('')}</div>`;
    }
    h += `<div class="txt">${txtHTML(e)}</div>`;
    if (S.lang === 'hu') h += `<div class="note">${t('untr')}</div>`;
    h += details(e, i) + social(e);
    bd.innerHTML = h;
    if (instant) r.classList.add('open'); else if (!r.classList.contains('open')) requestAnimationFrame(() => requestAnimationFrame(() => r.classList.add('open')));
    $$('button[data-k]', bd).forEach(b => b.onclick = ev => { ev.stopPropagation(); lightbox(media, +b.dataset.k, b); });
    fillLike(bd, e);
    { const db = $('.detb', bd); if (db) db.onclick = () => { const x = db.closest('.detx'); x.classList.toggle('open'); db.setAttribute('aria-expanded', x.classList.contains('open')); }; }
    const f = $('form', bd);
    { const inp = f && $('input', f); if (inp) inp.addEventListener('input', () => f.classList.toggle('has', !!plain(inp.value))); /* send turns brick with text */
      const cb = $('.cbtn', bd); if (cb) cb.onclick = () => { f.classList.add('open'); cb.hidden = true; inp.focus(); }; }
    if (f) f.onsubmit = ev => {
      ev.preventDefault(); const inp = $('input', f), tx = plain(inp.value); if (!tx) return;
      if (f.dataset.busy) return; f.dataset.busy = '1';
      Api.comment(TRIP.id, e.id, inp.value.trim()).then(c => {
        (CM[e.id] = CM[e.id] || []).push(c);
        fillRow(i, true); requestAnimationFrame(() => revealBottom($('.cbtn', rowEls[i]) || $('form', rowEls[i]))); /* f26 */
      }, () => { delete f.dataset.busy; shareNote(uiT('sendFail')); });
    };
  }
  /* f19: the same button node in both states, only fill, colour and count change; the scroll position is kept */
  function fillLike(bd, e) {
    const lk = $('.like', bd); if (!lk) return;
    lk.onclick = async () => {
      const pb = $('#pbody'), st = pb.scrollTop, was = RX[e.id] || { heart: 0, mine: false };
      const show = () => {
        lk.classList.toggle('on', liked(e)); lk.setAttribute('aria-pressed', liked(e)); $('span', lk).textContent = likeCount(e);
        const lt = $('.likers', bd); if (lt) lt.textContent = likers(e);
      };
      RX[e.id] = { heart: Math.max(0, was.heart + (was.mine ? -1 : 1)), mine: !was.mine }; show(); /* at once, the server confirms */
      lk.classList.remove('pop'); void lk.offsetWidth; if (liked(e)) lk.classList.add('pop');
      pb.scrollTop = st; lk.blur();
      try { const r = await Api.react(TRIP.id, e.id); RX[e.id] = { heart: r.heart, mine: r.mine }; } catch (x) { RX[e.id] = was; }
      show();
    };
  }
  /* f26: scroll so that el (and 24 px below it) is inside the visible part of the list */
  function revealBottom(el) {
    if (!el) return; const pb = $('#pbody'), pr = pb.getBoundingClientRect(), er = el.getBoundingClientRect();
    const over = er.bottom - (Math.min(pr.bottom, innerHeight) - 24 - 8); if (over > 0) { ignoreUntil = performance.now() + 400; pb.scrollTop += over; }
  }
  function details(e, i) {
    let h = '', sunV = '', wayShort = '', wayLine = '', co2 = '', total = 0, cl = [];
    if (e.ll) {
      const s = sunTimes(e.ll[0], e.ll[1], e.date, e.tz);
      if (s) { sunV = `${s.rise}–${s.set}`; h += `<div>${I('sunrise', 16)}<span class="nw" title="${esc(t('sun', s.rise, s.set))}" aria-label="${esc(t('sun', s.rise, s.set))}">${s.rise}–${s.set}</span></div>`; } /* f14 */
    }
    const tr = e.transport;
    if (tr && tr.mode) {
      let prev = null; for (let k = i - 1; k >= 0; k--) if (TRIP.entries[k].ll) { prev = TRIP.entries[k].ll; break; }
      const km = prev && e.ll ? Mini.dist(prev, e.ll) : 0, kg = km * (CO2[tr.mode] || 0) / 1000;
      const route = tr.from && tr.to && plain(tr.from) !== plain(tr.to) ? t('fromTo', clean(tr.from), clean(tr.to)) : '';
      const dist = km >= 3 ? `${num(km)} km${kg > 0 ? ' · ' + (kg < 1 ? t('co2low') : t('co2', num(kg))) : ''}` : '';
      const md = t('mode')[tr.mode] || tr.mode;
      wayShort = [md, km >= 3 ? `${num(km)} km` : ''].filter(Boolean).join(' · ');
      wayLine = [md, tr.from && tr.to && plain(tr.from) !== plain(tr.to) ? `${clean(tr.from).replace(/\s*\([^)]*\)/g, '')} → ${clean(tr.to).replace(/\s*\([^)]*\)/g, '')}` : '', km >= 3 ? `${num(km)} km` : ''].filter(Boolean).join(' · ');
      co2 = kg > 0 ? (kg < 1 ? '< 1 kg' : `~ ${num(kg)} kg`) : '';
      h += `<div>${I(Mini.modeIcon(tr.mode), 16)}<span>${[md, route, dist].filter(Boolean).join(', ')}</span></div>`;
    }
    const cs = e.costs || [];
    if (cs.length) {
      const cash = cs.filter(c => /cash|bargeld|withdraw/i.test(c.label || '')), rest = cs.filter(c => !cash.includes(c));
      const lines = rest.map(c => [clean(c.label) || (t('cat') || {})[c.category] || '', c.amount]); if (cash.length) lines.push([t('cash'), cash.reduce((a, c) => a + c.amount, 0)]);
      cl = lines; total = lines.reduce((a, l) => a + l[1], 0);
      h += `<div>${I('wallet', 16)}<div class="costs">${lines.map(([l, a]) => `<div><span class="cl">${l}</span><span>${chf2(a)}</span></div>`).join('')}</div></div>`;
    }
    if (!h) return '';
    {
      const rows = [];if (sunV) rows.push(`${uiT('sunS')} ${sunV}`);if (wayLine) rows.push(wayLine);cl.forEach(([l, a]) => rows.push([l, chf2(a)].filter(Boolean).join(' · ')));return `<div class="det dlist">${rows.map(r => `<div class="dl"><span>${r}</span></div>`).join('')}</div>`;
    }
    return `<div class="det">${h}</div>`;
  }
  /* comments and hearts of the open trip, from the server (reader only). CM: entry id -> comments, RX: entry id -> {heart, mine} */
  let CM = {}, RX = {}, socialFor = null;
  async function loadSocial() {
    const id = TRIP && TRIP.id; CM = {}; RX = {}; socialFor = id;
    if (!id || stranger() || looking) return;
    const [cs, rx] = await Promise.all([Api.comments(id).catch(() => []), Api.reactions(id).catch(() => ({}))]);
    if (socialFor !== id) return;
    for (const c of cs || []) (CM[c.day] = CM[c.day] || []).push(c);
    RX = rx || {};
    if (openIdx >= 0 && rowEls[openIdx] && $('.cm', rowEls[openIdx])) fillRow(openIdx, true);
  }
  const comments = e => (CM[e.id] || []).map(c => ({ id: c.id, who: c.name, text: c.text, at: c.ts * 1000, mine: !!c.mine }));
  const liked = e => !!(RX[e.id] && RX[e.id].mine);
  const likeCount = e => (RX[e.id] && RX[e.id].heart) || 0;
  const likeHTML = e => `<button class="like ${liked(e) ? 'on' : ''}" aria-pressed="${liked(e)}" aria-label="${t('like')}">${I('heart', 20, 1.9)}<b class="lw">${esc(t('like'))}</b><span>${likeCount(e)}</span></button>`; /* PER-24: the heart says what it does */
  /* who gave a heart, in words. The server sends the count and whether one is yours, not the names. */
  const likers = e => {
    const n = likeCount(e), me = liked(e); if (!n) return '';
    if (!me) return uiT('heartsN', n);
    return n === 1 ? sentence(uiT('you')) : `${sentence(uiT('you'))} ${uiT('and')} ${uiT('others', n - 1)}`;
  };
  function social(e) {
    if (looking) return ''; /* a visitor reads, comments and hearts are for readers */
    const cs = comments(e), mine = c => c.mine;
    /* heading + initials */
    const item = c => {
      const ag = agoBtn(relAgo(c.at), exactAt(c.at));
      return `<div class="c cb"><span class="av" aria-hidden="true">${esc([...plain(c.who)][0] || '?')}</span><div class="cx"><div class="ch1"><b>${esc(c.who)}${mine(c) ? ' · ' + esc(uiT('you')) : ''}</b><small>${ag}</small></div><div class="ct">${clean(c.text)}</div></div></div>`;
      return `<div class="c"><b>${esc(c.who)}</b>${clean(c.text)} <small>${ag}</small></div>`;
    };
    const hl = `${uiT('comments')} (${cs.length})`;
    const head = `<div class="chd"><span>${esc(hl)}</span>${''}</div>`;
    /* ghost heart + names */
    const acts = `<div class="acts">${likeHTML(e)}<span class="likers">${esc(likers(e))}</span></div>`;
    /* arrow icon in the field */
    const inp = `<input type="text" placeholder="${t('cph')}" aria-label="${t('cph')}" maxlength="300">`;
    const form = `<form class="fb"><div class="fwrap">${inp}<button class="fsend" type="submit" aria-label="${t('send')}">${I('arrow-up', 18, 2.2)}<span>${esc(t('send'))}</span></button></div></form>`;
    return `${acts}<div class="cm">${head}${cs.map(item).join('')}${form}</div>`;
  }

  /* scroll = time: the snake follows at once, the map flies when the scrolling settles */
  let raf = 0;
  $('#pbody').addEventListener('scroll', () => {
    if (performance.now() < ignoreUntil || tab !== 'days' || !thread || mapMode !== 'trip' || raf || replaying) return;
    raf = requestAnimationFrame(() => {
      raf = 0; const pb = $('#pbody'), st = pb.scrollTop + 70;
      const ord = rowsOrd(); let k = ord.length - 1;
      if (pb.scrollTop + pb.clientHeight < pb.scrollHeight - (parseFloat(pb.style.paddingBottom) || 0) - 6) {
        let lo = 0, hi = ord.length - 1; /* first row whose bottom is below the top edge */
        while (lo < hi) { const m = (lo + hi) >> 1; if (ord[m].offsetTop + ord[m].offsetHeight > st) hi = m; else lo = m + 1; }
        k = lo;
      }
      const idx = ord.length ? +ord[k].dataset.i : -1;
      if (idx === curIdx || idx < 0) return;
      thread.to(idx, 380); updateDayUI(idx, true);
      clearTimeout(focusT); focusT = setTimeout(() => focusDay(idx), 320);
    });
  }, { passive: true });

  /* ---------- weather ---------- */
  /* FERN-38: the forecast the server keeps for the place readers see (api/weather, refreshed there at most every
     30 min); the browser never calls a weather service. One answer per page load, fetched again after a sign-in. */
  let WXD, wxAsk = null;
  const dayName = (d, i) => i === 0 ? t('today') : new Date(d + 'T12:00:00').toLocaleDateString(loc(), { weekday: 'short' }).replace('.', '');
  function fetchWx() {
    if (looking) return Promise.resolve(null);
    if (WXD !== undefined) return Promise.resolve(WXD);
    return wxAsk || (wxAsk = Api.weather().then(r => r && r.forecast && r.forecast.current ? r.forecast : null, () => null).then(d => (WXD = d)));
  }
  const forgetWx = () => { WXD = undefined; wxAsk = null; };
  /* the place that forecast is for: the same rule as the server's (delayed phone position while the trip runs, else the last placed day) */
  const wxPlace = () => phoneNow() || lastPlaced(TRIP);
  /* ==================== WEATHER ==================== */
  Object.assign(Icon.paths, {
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>',
    'chevron-down': '<path d="m6 9 6 6 6-6"/>', check: '<path d="M20 6 9 17l-5-5"/>', list: '<path d="M3 5h.01M3 12h.01M3 19h.01M8 5h13M8 12h13M8 19h13"/>',
  });
  let wxMode = null;/* 'trip' | 'now' */
  const isFinished = () => TRIP.to < TODAY;
  const cap1 = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
  function renderWeather() {
    const pb = $('#pbody'), live = TRIP.id === LIVE, fin = live && isFinished();
    let mode = 'now';
    const seg = '';
    const dates = `<div class="wtrip-d muted">${esc(rangeTxt(TRIP.from, TRIP.to))}</div>`;
    const head = '';
    const h3 = undefined;
    const hist = historyWx(h3);
    pb.innerHTML = `<div class="wxp">${seg}${head}${''}${live ? '<div id="wxNow" class="wnow"><div class="wsk"></div></div>' : ''}${hist}${live ? planOutlook() : ''}</div>`;
    $$('.wseg button', pb).forEach(b => b.onclick = () => { wxMode = b.dataset.m; renderWeather(); });
    bindHistory(pb);
    if (live) liveWx();
  }
  async function liveWx() {
    const e = wxPlace(), box = $('#wxNow'), my = tab;
    const d = e ? await fetchWx() : null;
    if (!box || tab !== 'weather' || my !== tab || !$('#wxNow')) return;
    if (!e) { $('#wxNow').innerHTML = `<div class="wnote">${t('offline')}</div>`; return; }
    const place = esc(town(e));
    const note = `<div class="wnote">${t('wxNote', DELAY_H)}</div>`;
    const fin = isFinished();
    if (!d || !d.current) {
      const w = e.weather;
      $('#wxNow').innerHTML = `<div class="wplace">${place}</div><div class="wbig">${I(Mini.wxIcon(w && w.code), 44, 1.4)}<span>${w ? deg(w.tempMax) : '-'}</span></div>
        <div class="wcond">${w ? `${esc(wxText(w.code))}, ${deg(w.tempMax)} / ${deg(w.tempMin)}` : ''}</div>${note}<div class="wnote">${t('offline')}</div>`;
      return;
    }
    const c = d.current, da = d.daily, hr = d.hourly, clk = t('clock') ? ' ' + t('clock') : '';
    const lt = new Date(Date.now() + d.utc_offset_seconds * 1000).toISOString().slice(11, 16);
    const h0 = Math.max(0, hr.time.findIndex(x => x >= c.time.slice(0, 13) + ':00'));
    const hourCell = k => `<div class="hr"><span>${hr.time[h0 + k].slice(11, 13)}</span>${I(Mini.wxIcon(hr.weather_code[h0 + k]), 20, 1.6)}<b>${deg(hr.temperature_2m[h0 + k])}</b></div>`;
    let hours;
    hours = `<div class="hrs hg">${[0, 2, 4, 6, 8, 10, 12, 14].map(k => hourCell(k)).join('')}</div>`;
    /* daily rows */
    const lo = Math.min(...da.temperature_2m_min.slice(1)), hi = Math.max(...da.temperature_2m_max.slice(1));
    let days;
    {
      const idx = [0, 1, 2, 3, 4, 5], L0 = Math.min(...idx.map(i => da.temperature_2m_min[i])), H0 = Math.max(...idx.map(i => da.temperature_2m_max[i])), sp = H0 - L0 || 1;
      days = idx.map(i => {
        const a = da.temperature_2m_min[i], b = da.temperature_2m_max[i], mm = da.precipitation_sum[i], rain = mm >= 0.5, cd = da.weather_code[i];
        const ic = rain ? (mm >= 5 ? 'cloud-rain' : 'cloud-drizzle') : (cd >= 51 ? 'cloud' : Mini.wxIcon(cd)), l = (a - L0) / sp * 100, w = Math.max(5, (b - a) / sp * 100);
        const nm = `<span class="dn">${esc(dayName(da.time[i], i))}</span><span class="di">${I(ic, 20, 1.6)}</span>`;
        const mmc = `<span class="dr">${rain ? num(mm) + ' mm' : '–'}</span>`;
        let fill = '';{ const x30 = (30 - a) / (b - a || 1) * 100; fill = `left:${l}%;width:${w}%;` + (b <= 30 ? 'background:var(--sv-muted)' : a >= 30 ? 'background:var(--sv-accent)' : `background:linear-gradient(90deg,var(--sv-muted) ${x30}%,var(--sv-accent) ${x30}%)`); }
        const dot = '';
        return `<div class="dy2">${nm}${mmc}<span class="dt">${deg(a)}</span><span class="dbar"><i style="${fill}"></i>${dot}</span><span class="dt">${deg(b)}</span></div>`;
      }).join('');
    }
    const sr = da.sunrise[0].slice(11, 16), ss = da.sunset[0].slice(11, 16), wind = `${num(c.wind_speed_10m)} km/h`, rainNow = `${nf(+c.precipitation)} mm`;
    const F = [['wind', wind, t('wWind')], ['droplets', rainNow, t('wRain')], ['sunrise', sr, t('wRise')], ['sunset', ss, t('wSet')]];
    const facts = `<div class="wfacts wf-b">${F.map(([ic, v, l]) => `<span class="fc"><span class="fv">${I(ic, 16)}${v}</span><small>${l}</small></span>`).join('')}</div>`;
    /* place line */
    let ph;
    if (fin)
      ph = `<div class="wplace">${place} heute</div><div class="wdate">${esc(new Date(TODAY + 'T12:00:00').toLocaleDateString(loc(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))} · am letzten Reiseort</div>`;
    else
      ph = `<div class="wplace">${place}<span class="muted">, ${lt}${clk}</span></div>`;
    const cond = wxText(c.weather_code), ic0 = Mini.wxIcon(c.weather_code);
    const hero = `<div class="wbig">${I(ic0, 32, 1.3)}<span>${deg(c.temperature_2m)}</span></div><div class="wcond">${esc(cond)}, ${t('feels', deg(c.apparent_temperature))}, ${t('todayHL', deg(da.temperature_2m_max[0]), deg(da.temperature_2m_min[0]))}</div>`;
    const more = '';
    $('#wxNow').innerHTML = `${ph}${hero}${facts}${note}<h3>${t('nextH')}</h3>${hours}<h3>${t('nextD')}</h3><div class="dys">${days}</div>${more}`;
    renderNow();
  }
  /* + owner (r6): after 'Bangkok heute' and the trip's own weather, what the next places will bring (climate values of the plan stops) */
  function planOutlook() {
    if (!PLAN || !PLAN.length) return '';
    const yr = 2027, start = new Date("2027-" + PLAN[0].from + 'T12:00:00'), dd = Math.max(0, Math.round((start - new Date(TODAY + 'T12:00:00')) / 864e5));
    const f = md => new Date("2027-" + md + 'T12:00:00').toLocaleDateString(loc(), { day: 'numeric', month: 'short' }).replace('.', '');
    const ic = s => s.rain >= 35 ? 'cloud-rain' : s.rain >= 20 ? 'cloud-sun' : 'sun';
    const rows = PLAN.slice(0, 8).map(s => `<div class="po"><span class="pn"><b>${esc(s.n)}</b><small>${esc(f(s.from))}${s.to !== s.from ? '–' + esc(f(s.to)) : ''}</small></span><span class="pi">${I(ic(s), 20, 1.6)}</span><span class="pt">${deg(s.tn)} / ${deg(s.tx)}</span><span class="pr">${num(s.rain)} %</span></div>`).join('');
    return `<section class="wout"><h3>${esc(t('wxAhead'))}</h3><p class="wnote">${esc(t('planWx', start.toLocaleDateString(loc(), { day: 'numeric', month: 'long' }), dd))}</p><div class="pos">${rows}</div>${PLAN.length > 8 ? `<p class="wnote">${esc(t('morePlaces', PLAN.length - 8))}</p>` : ''}</section>`;
  }
  /* h3: undefined = the default title, null = none, string = that title. */
  function historyWx(h3) {
    const E = histE();if (E.length < 2) return '';
    const W = 340, H = 120, n = E.length;
    const title = h3 === null ? '' : `<h3>${h3 !== undefined ? esc(h3) : TRIP.id === LIVE ? t('sofar') : t('wxTrip')}</h3>`;
    const sumParts = wxSumTxt(E);
    sumParts[0] = 'Im Schnitt ' + sumParts[0].replace(/^.*\s(\S+°)$/, '$1');
    const sum = `<div class="muted" id="hsum" data-sep="${' · '}" style="font-size:0.8438rem;min-height:20px">${nwJoin(sumParts, ' · ')}</div>`;
    const pl_ = 28, pr = 30, pt = 14, pb = 6;
    const hiAll = E.map(e => e.weather.tempMax), loAll = E.map(e => e.weather.tempMin);
    /* f15: axis in round 10 degree steps derived from the data (20/30/40) */
    const mx = Math.ceil(Math.max(...hiAll) / 10) * 10, mn = Math.floor(Math.min(...loAll) / 10) * 10, ticks = [];for (let v = mn; v <= mx; v += 10) ticks.push(v);
    const X = i => pl_ + (i + 0.5) / n * (282), Y = v => pt + (1 - (v - mn) / (mx - mn || 1)) * (100);
    const top = E.map((e, i) => `${X(i)},${Y(e.weather.tempMax)}`), bot = E.map((e, i) => `${X(i)},${Y(e.weather.tempMin)}`).reverse();
    const vbH = 200;
    let s = `<svg class="ch" id="hch" viewBox="0 0 ${W} ${vbH}" role="img" aria-label="${esc(t('wxTrip'))}">`;
    ticks.forEach(v => { s += `<line x1="${pl_}" x2="${310}" y1="${Y(v)}" y2="${Y(v)}" class="gl"/><text class="ax" x="${22}" y="${Y(v) + 3.5}" text-anchor="end">${deg(v)}</text>`; });
    const bw = (282) / n;
    s += `<polygon points="${top.concat(bot).join(' ')}" class="band"/><polyline class="s1" points="${top.join(' ')}" fill="none" stroke-width="1.8" stroke-linejoin="round"/><polyline class="s2" points="${bot.slice().reverse().join(' ')}" fill="none" stroke-width="1.4" stroke-linejoin="round"/>`;
    s += `<text class="lab" x="${314}" y="${Y(E[n - 1].weather.tempMax) + 4}">Max</text><text class="lab m" x="${314}" y="${Y(E[n - 1].weather.tempMin) + 4}">Min</text>`;
    const pm = Math.max(...E.map(e => e.weather.precipitation || 0), 5), y0 = 182;
    const tall = E.map((e, i) => [e.weather.precipitation || 0, i]).sort((a, b) => b[0] - a[0]).slice(0, 2).map(a => a[1]);
    E.forEach((e, i) => { const v = e.weather.precipitation || 0; if (v > 0.1) { const h = Math.max(2, v / pm * 44); s += `<rect x="${X(i) - bw * 0.3}" y="${y0 - h}" width="${bw * 0.6}" height="${h}" rx="1" class="f2"/>`; if (tall.includes(i)) s += `<text class="lab" x="${X(i)}" y="${y0 - h - 4}" text-anchor="middle">${num(v)}</text>`; } });
    s += `<line x1="${pl_}" x2="${310}" y1="${y0}" y2="${y0}" class="gl"/><text class="ax" x="${22}" y="${180}" text-anchor="end">mm</text><rect id="hsel" class="f1" x="0" y="${pt}" width="${bw}" height="${168}" opacity="0" />`;
    s += `<text class="ax" x="${pl_}" y="${196}">${esc(fd(E[0].date))}</text><text class="ax" x="${310}" y="${196}" text-anchor="end">${esc(fd(E[n - 1].date))}</text></svg>`;
    return `${title}${sum}${s}`;
  }
  /* f15: the history ignores a first point that lies more than a day before the trip, has no value, or is the home day (a jump of over 8 degrees to the next day) */
  function histE() {
    let E = TRIP.entries.filter(e => e.weather && e.weather.tempMax != null && e.weather.tempMin != null);
    if (E.length > 2 && (dayDiff(TRIP.from, E[0].date) < -1 || Math.abs(E[0].weather.tempMax - E[1].weather.tempMax) > 8)) E = E.slice(1);
    return E;
  }
  /* each part of the summary stays on one line (no 'mm' alone on a line) */
  const nwJoin = (parts, sep) => parts.map(p => `<span class="nw">${esc(p)}</span>`).join(sep || ', ');
  function wxSumTxt(E) {
    const rainy = E.filter(e => e.weather.precipitation >= 1).length, tot = E.reduce((a, e) => a + (e.weather.precipitation || 0), 0);
    const avg = E.reduce((a, e) => a + e.weather.tempMax, 0) / E.length;
    return [`${t('wxAvg')} ${deg(avg)}`, `${rainy} ${t('wxRain', rainy)}`, `${num(tot)} mm`];
  }
  function bindHistory(pb) {
    const svg = $('#hch', pb);
    if (!svg) { const st = $('.dstrip', pb), sm = $('#hsum', pb); if (st) { const E0 = histE(), o0 = sm.innerHTML; $$('.dc', st).forEach(c => { const show = () => { const e = E0[+c.dataset.i], w = e.weather; $$('.dc.on', st).forEach(x => x.classList.remove('on')); c.classList.add('on'); sm.innerHTML = nwJoin([fd(e.date, { weekday: 'short', day: 'numeric', month: 'short' }), `${deg(w.tempMax)} / ${deg(w.tempMin)}`, wxText(w.code)].concat(w.precipitation >= 0.5 ? [num(w.precipitation) + ' mm'] : [])); }; c.onclick = show; c.onmouseenter = show; }); st.onmouseleave = () => { sm.innerHTML = o0; $$('.dc.on', st).forEach(x => x.classList.remove('on')); }; } return; }
    const E = histE(), n = E.length, sum = $('#hsum', pb), orig = sum.innerHTML, sel = $('#hsel', svg);
    const at = ev => { const r = svg.getBoundingClientRect(), x = (ev.clientX - r.left) / r.width * 340; const i = clamp(Math.floor((x - 28) / ((308) / n)), 0, n - 1); const e = E[i], w = e.weather;
      sum.innerHTML = nwJoin([fd(e.date, { weekday: 'short', day: 'numeric', month: 'short' }), `${deg(w.tempMax)} / ${deg(w.tempMin)}`, wxText(w.code)].concat(w.precipitation >= 0.5 ? [num(w.precipitation) + ' mm'] : []), sum.dataset.sep);
      sel.setAttribute('x', 28 + i * ((308) / n)); sel.setAttribute('opacity', .06); };
    svg.addEventListener('pointerdown', at); svg.addEventListener('pointermove', ev => { if (ev.buttons || ev.pointerType === 'mouse') at(ev); });
    /* a finger that lifts keeps the day; only the mouse resets on leave */
    svg.addEventListener('pointerleave', ev => { if (ev.pointerType !== 'mouse') return; sum.innerHTML = orig; sel.setAttribute('opacity', 0); });
  }

  /* ---------- budget (only trips that have one). : totals, category colour, order, places table ---------- */
  function renderBudget() {
    const pb = $('#pbody');
    /* PER-59: flights and hotels paid before the trip (trip.json costs.items) count in the total and the categories,
       and are listed apart; the course starts at what was booked ahead */
    const BK = (TRIP.booked || []).filter(c => c.amount > 0), bkSum = BK.reduce((s, c) => s + c.amount, 0);
    const E = TRIP.entries, tot = bkSum + E.reduce((s, e) => s + Mini.dayCost(e), 0), plan = TRIP.budget && TRIP.budget.total, days = nDays(TRIP.from, TRIP.to);
    const perPlan = plan ? plan / days : 0;/* f18: the same day count as the header */
    const cum = [];E.map(Mini.dayCost).reduce((s, v, i) => (cum[i] = s + v), bkSum);
    /* PER-62 (draft 3C): one bar per calendar day; a day with no cost entered is hatched, so it never reads as a cheap day */
    const dts = E.map(e => e.date).concat(TRIP.from, TRIP.to).filter(Boolean).sort(), d0 = dts[0], nd = d0 ? nDays(d0, dts[dts.length - 1]) : 0;
    const dayRows = Array.from({ length: nd }, (_, i) => { const d = new Date(Date.parse(d0 + 'T12:00:00Z') + i * 864e5).toISOString().slice(0, 10), es = E.filter(e => e.date === d); return { d, has: es.some(e => (e.costs || []).length), v: es.reduce((s, e) => s + Mini.dayCost(e), 0) }; });
    /* PER-62 (draft 3A): cash withdrawals and doctor bills come out of 'other' when their label says so */
    const kind = c => { const k = c.category || 'other', l = c.label || ''; if (k !== 'other') return k; return /\b(cash|bargeld|atm|geldautomat|bancomat|withdrawal|abhebung)\b/i.test(l) ? 'cash' : /medical|clinic|klinik|hospital|spital|arzt|doctor|dental|pharma|apothek|patika|farmac/i.test(l) ? 'doctor' : 'other'; };
    const cats = {};E.flatMap(e => e.costs || []).concat(BK).forEach(c => cats[kind(c)] = (cats[kind(c)] || 0) + (c.amount || 0));
    const tail = ['cash', 'doctor', 'other'];
    const catRows = Object.entries(cats).filter(r => !tail.includes(r[0])).sort((a, b) => b[1] - a[1]).concat(tail.filter(k => cats[k]).map(k => [k, cats[k]]));
    const catSum = catRows.reduce((s, r) => s + r[1], 0) || 1;
    /* totals */
    const over = plan && tot > plan;
    let h = '<div class="bud">';
    h += `<div class="big">${chf(tot)}${plan ? `<small>${t('of')} ${chf(plan)}</small>` : ''}</div>`;
    if (plan) {
      h += `<div class="bar${over ? ' over' : ''}"><i style="width:${Math.min(100, tot / plan * 100)}%"></i></div>`;
      h += `<div class="stats"><div><small>${esc(t('perDayL'))}</small><b>${chf(tot / days)}</b></div><div><small>${esc(t('planPerDay'))}</small><b>${chf(perPlan)}</b></div></div>`;
    }
    if (bkSum) h += `<p class="bkof">${esc(t('bookedOf', chf(bkSum)))}</p>`;
    /* categories: every bar is its share of the total, one stacked bar of all of them on top */
    const catName = k => esc(t('cat')[k] || k), pct = v => Math.round(v / catSum * 100);
    const kc = k => `k-${/^[a-z]+$/.test(k) ? k : 'x'}`;
    let catH = `<div class="stack" role="img" aria-label="${esc(catRows.map(([k, v]) => `${t('cat')[k] || k} ${pct(v)} %`).join(', '))}">${catRows.map(([k, v]) => `<i class="${kc(k)}" style="width:${v / catSum * 100}%"></i>`).join('')}</div>`;
    catH += catRows.map(([k, v]) => `<div class="cat ${kc(k)}" role="group" aria-label="${esc(catName(k))}: CHF ${num(v)}, ${pct(v)} Prozent"><span aria-hidden="true"><i class="dot"></i>${catName(k)}</span><span class="b"><i style="width:${v / catSum * 100}%"></i></span><span class="v">${num(v)}<small>${pct(v)} %</small></span></div>`).join('');
    const split = ['cash', 'doctor'].filter(k => cats[k]).map(k => t('cat')[k]);
    catH += `<p class="bnote">${esc(split.length ? t('catNote', split.join(` ${t('and')} `)) : t('catNote0'))}${cats.cash ? ' ' + esc(t('cashNote')) : ''}</p>`;
    /* charts */
    const noEntry = dayRows.filter(r => !r.has).length;
    const dayKey = [plan ? t('overPlan') : '', noEntry ? t('noEntry', noEntry) : ''].filter(Boolean).join(' · ');
    h += `<h3>${t('cats')}</h3>${catH}`;
    h += `<h3>${esc(t('everyDay'))}${dayKey ? ` <small>· ${esc(dayKey)}</small>` : ''}</h3>${barChart(dayRows, perPlan, 150)}`;
    h += `<details class="dis"><summary>${esc(t('spendCourse'))}${I('chevron-down', 16)}</summary>${lineChart(cum, plan, E)}</details>`;
    /* the bookings themselves, biggest first */
    if (BK.length) h += `<h3>${esc(t('bookedH'))}</h3><div class="tb bk"><span class="th"></span><span class="th n">CHF</span>${BK.slice().sort((a, b) => b.amount - a.amount).map(c => `<span class="c">${c.label ? clean(c.label) : catName(c.category)}</span><span class="c n">${num(c.amount)}${c.currency && c.currency !== 'CHF' ? ` <small>${esc(c.currency)}</small>` : ''}</span>`).join('')}</div>`;
    /* countries and places */
    const home = TRIP.entries.length ? (INDEX && INDEX.home) || 'CH' : 'CH';
    const byC = {};
    E.forEach(e => { const c = e.country || e.cc || '?', p = (town(e) || '?'); const o = byC[c] = byC[c] || { cc: e.cc, dates: new Set(), cost: 0, places: {} }; const cost = Mini.dayCost(e); o.dates.add(e.date); o.cost += cost; const pp = o.places[p] = o.places[p] || { dates: new Set(), cost: 0 }; pp.dates.add(e.date); pp.cost += cost; });
    const placeRows = o => {
      const ps = Object.entries(o.places).filter(([, p]) => p.cost > 0).sort((a, b) => b[1].cost - a[1].cost).slice(0, 4);
      let r = ps.map(([p, v]) => `<span class="p">${esc(p)}</span><span class="p n">${v.dates.size}</span><span class="p n">${num(v.cost)}</span>`).join('');
      /* f17: a last row with the real sums of the omitted places, so every country's rows add up to its total */
      const rd = o.dates.size - ps.reduce((a, [, v]) => a + v.dates.size, 0), rc = o.cost - ps.reduce((a, [, v]) => a + v.cost, 0);
      if (ps.length && (rd > 0 || rc >= 0.5)) r += `<span class="p">${t('moreP')}</span><span class="p n">${Math.max(0, rd)}</span><span class="p n">${num(Math.max(0, rc))}</span>`;
      return r;
    };
    {
      h += `<h3>${t('places')}</h3>`;
      let ent = Object.entries(byC).sort((a, b) => b[1].cost - a[1].cost);
      const multi = ent.length > 1;
      if (multi) ent = ent.filter(([, o]) => o.cc !== home).concat(ent.filter(([, o]) => o.cc === home));
      h += `<div class="tb"><span class="th"></span><span class="th n">${t('colDays')}</span><span class="th n">CHF</span>`;
      ent.forEach(([c, o]) => {
        if (multi && o.cc === home) { h += `<span class="c">${esc(t('beforeAfter'))}</span><span class="c n">${o.dates.size}</span><span class="c n">${num(o.cost)}</span>`; return; }
        h += `<span class="c">${clean(c)}</span><span class="c n">${o.dates.size}</span><span class="c n">${num(o.cost)}</span>` + placeRows(o);
      });
      h += '</div>';
    }
    pb.innerHTML = h + '</div>';
    $$('.cxr', pb).forEach(b => b.onclick = () => { const o = b.parentNode.classList.toggle('open'); b.setAttribute('aria-expanded', o); });
  }
  function lineChart(cum, plan, E, H = 130) {
    const W = 340, pl_ = 34, pr = 6, pt = 8, pb = 18, max = Math.max(plan || 0, cum[cum.length - 1] || 1) * 1.04, n = cum.length;
    const X = i => pl_ + (n > 1 ? i / (n - 1) : 1) * (300), Y = v => pt + (1 - v / max) * (H - pt - pb);
    let s = `<svg class="ch" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t('course'))}">`;
    [0, 0.5, 1].forEach(f => { const v = max * f; s += `<line x1="${pl_}" x2="${334}" y1="${Y(v)}" y2="${Y(v)}" class="gl"/><text class="ax" x="${28}" y="${Y(v) + 3.5}" text-anchor="end">${num(Math.round(v / 100) * 100)}</text>`; });
    if (plan) s += `<line class="s2" x1="${X(0)}" y1="${Y(0)}" x2="${X(n - 1)}" y2="${Y(plan)}" stroke-dasharray="4 4"/>`;
    s += `<polyline class="s1" fill="none" stroke-width="2" stroke-linejoin="round" points="${cum.map((v, i) => `${X(i)},${Y(v)}`).join(' ')}"/>`;
    s += `<text class="ax" x="${pl_}" y="${H - 3}">${esc(fd(E[0].date))}</text><text class="ax" x="${334}" y="${H - 3}" text-anchor="end">${esc(fd(E[n - 1].date))}</text></svg>`;
    return s;
  }
  /* PER-62 (draft 3C): days = [{d, has, v}]; red = over the daily plan, hatched = a day without an entry, the dearest day named */
  function barChart(days, planDay, H = 150) {
    const W = 340, pl_ = 34, pt = 22, pb = 18, per = days.map(r => r.v), max = Math.max(planDay * 1.1, ...per, 1), n = days.length || 1, bw = 300 / n;
    const Y = v => pt + (1 - v / max) * (H - pt - pb), y0 = Y(0), step = Math.max(1, Math.ceil(n / 6));
    let s = `<svg class="ch dch" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t('spendPerDay'))}"><defs><pattern id="bhatch" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="4" class="s2"/></pattern></defs>`;
    s += `<line x1="${pl_}" x2="${334}" y1="${y0}" y2="${y0}" class="gl"/>`;
    days.forEach((r, i) => {
      const x = pl_ + i * bw + bw * 0.18, w = bw * 0.64, tip = `<title>${esc(r.has ? t('dayAria', fd(r.d), chf(r.v)) : t('dayNone', fd(r.d)))}</title>`;
      if (!r.has) s += `<rect x="${x}" width="${w}" y="${y0 - 5}" height="5" fill="url(#bhatch)">${tip}</rect>`;
      else if (r.v > 0) s += `<rect x="${x}" width="${w}" y="${Y(r.v)}" height="${y0 - Y(r.v)}" class="${planDay && r.v > planDay ? 'fr' : 'fm'}" rx="1">${tip}</rect>`;
      if (i % step === 0) s += `<text class="ax" x="${x + w / 2}" y="${H - 3}" text-anchor="middle">${i + 1}</text>`;
    });
    if (planDay) s += `<line class="pl" x1="${pl_}" x2="${334}" y1="${Y(planDay)}" y2="${Y(planDay)}" stroke-dasharray="4 3"/><text class="ax" x="${28}" y="${Y(planDay) + 3.5}" text-anchor="end">${num(planDay)}</text>`;
    if (Math.max(...per) > 0) { const mi = per.indexOf(Math.max(...per)), cx = pl_ + mi * bw + bw / 2, anch = cx > 260 ? 'end' : cx < 94 ? 'start' : 'middle'; s += `<text class="lab" x="${anch === 'end' ? cx + bw / 2 : anch === 'start' ? cx - bw / 2 : cx}" y="${Y(per[mi]) - 6}" text-anchor="${anch}">${chf(per[mi])} · ${esc(fd(days[mi].d))}</text>`; }
    return s + '</svg>';
  }
  /* ---------- trips: a list by year with a small route sketch (no map) ---------- */
  const med = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  function nearPts(pts) {
    const c = [med(pts.map(p => p[0])), med(pts.map(p => p[1]))];
    const near = pts.filter(p => Mini.dist(p, c) < 1500);
    return near.length < pts.length * 0.7 ? pts : near;
  }
  function sketch(pts, dashed, w = 64, h = 40) {
    if (!pts || !pts.length) return `<svg class="sk" width="${w}" height="${h}" aria-hidden="true"></svg>`;
    const P = dashed ? pts : nearPts(pts), la = P.map(p => p[0]), lo = P.map(p => p[1]);
    const cos = Math.cos(med(la) * Math.PI / 180);
    const x0 = Math.min(...lo), y0 = Math.min(...la), dx = (Math.max(...lo) - x0) * cos, dy = Math.max(...la) - y0, m = 6;
    const sc = Math.min(dx > 0.02 ? (w - 12) / dx : 1e9, dy > 0.02 ? (h - 12) / dy : 1e9);
    const one = sc > 1e8, ox = one ? w / 2 : (w - dx * sc) / 2, oy = one ? h / 2 : (h - dy * sc) / 2;
    const xy = p => [ox + (p[1] - x0) * cos * (one ? 0 : sc), h - oy - (p[0] - y0) * (one ? 0 : sc)];
    const qq = P.map(xy), line = qq.length > 1 ? `<polyline points="${qq.map(a => a.map(v => v.toFixed(1)).join(',')).join(' ')}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"${dashed ? ' stroke-dasharray="2 3.5" opacity=".7"' : ''}/>` : '';
    const ends = one ? [qq[0]] : [qq[0], qq[qq.length - 1]];
    return `<svg class="sk" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true">${line}${ends.map(a => `<circle cx="${a[0].toFixed(1)}" cy="${a[1].toFixed(1)}" r="2.4" class="sd" stroke="currentColor" stroke-width="1.4"/>`).join('')}</svg>`;
  }
  /* one sketch fitted to a w x h box. o = { pad, max (points), stroke } */
  function sketch2(pts, dashed, w, h, o = {}) {
    const pad = o.pad == null ? 6 : o.pad;
    if (!pts || !pts.length) return `<svg class="sk" width="${w}" height="${h}" aria-hidden="true"></svg>`;
    let P = dashed ? pts : nearPts(pts);
    if (o.max && P.length > o.max) P = P.filter((_, i) => i % Math.ceil(P.length / o.max) === 0 || i === P.length - 1);
    const la = P.map(p => p[0]), lo = P.map(p => p[1]), cos = Math.cos(med(la) * Math.PI / 180);
    const x0 = Math.min(...lo), y0 = Math.min(...la), dx = (Math.max(...lo) - x0) * cos, dy = Math.max(...la) - y0;
    const sc = Math.min(dx > 0.02 ? (w - 2 * pad) / dx : 1e9, dy > 0.02 ? (h - 2 * pad) / dy : 1e9), one = sc > 1e8;
    const ox = one ? w / 2 : (w - dx * sc) / 2, oy = one ? h / 2 : (h - dy * sc) / 2;
    const xy = p => [ox + (p[1] - x0) * cos * (one ? 0 : sc), h - oy - (p[0] - y0) * (one ? 0 : sc)], qq = P.map(xy), f = v => v.toFixed(1);
    if (one) return `<svg class="sk" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><circle cx="${f(qq[0][0])}" cy="${f(qq[0][1])}" r="3" fill="currentColor"/></svg>`;
    return `<svg class="sk" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline points="${qq.map(a => a.map(f).join(',')).join(' ')}" fill="none" stroke="currentColor" stroke-width="${o.stroke || 1.5}" stroke-linejoin="round" stroke-linecap="round"${dashed ? ' stroke-dasharray="2 3.5"' : ''}/></svg>`;
  }
  /* ---------- trips: a list by year (no map list). ----------- */
  const monS = d => new Date(d + 'T12:00:00').toLocaleDateString(loc(), { month: 'short' });
  const shortRange = (a, b) => { const A = new Date(a + 'T12:00:00'), B = new Date(b + 'T12:00:00'); if (S.lang !== 'de') { try { const f = new Intl.DateTimeFormat(loc(), { day: 'numeric', month: 'short' }); return a === b ? f.format(A) : f.formatRange(A, B).replace(/[\u2009\u202f\u00a0]/g, ' '); } catch (e) {} } /* FERN-36: en/hu dates from Intl, de unchanged */ if (a === b) return `${A.getDate()}. ${monS(a)}`; return A.getMonth() === B.getMonth() && A.getFullYear() === B.getFullYear() ? `${A.getDate()}.–${B.getDate()}. ${monS(b)}` : `${A.getDate()}. ${monS(a)} – ${B.getDate()}. ${monS(b)}`; };
  const noYear = s => plain(s).replace(/\s+(19|20)\d\d$/, '');
  const tripsMeta = () => ({ n: INDEX.trips.length, y: Math.min(...INDEX.trips.map(x => +x.from.slice(0, 4))) });
  const lastPlaced = T => (T.entries.filter(x => x.ll).slice(-1)[0]) || null;
  function tripRow(tr, cur) {
    const to = tripTo(tr), nd = nDays(tr.from, to), live = tr.id === LIVE;
    const on = tr.id === cur && mapMode === 'trip', cls = `trip ${on ? 'on' : ''}${live ? ' live' : ''}`;
    const img = () => tr.cover ? `<img${FI} width="56" height="56" loading="${'lazy'}" decoding="async" alt="" src="${Mini.img(tr.cover, 160)}">` : `<span class="ph">${I('map-pin', 20)}</span>`;
    const ctry = (tr.countries || []).filter(c => c !== 'CH'), cn = (ctry.length ? ctry : (tr.countries || [])).map(cName).join(', ');
    const tdx = `<span class="tdx"><span>${esc(t('nDays', nd))}</span><small>${esc(cn)}</small></span>${I('chevron-right', 16)}`;
    let sk = '';
    if (ROUTES[tr.id]) sk = `<span class="skt${live ? ' cur' : ''}">${sketch2(ROUTES[tr.id], false, 72, 48, { pad: 8, stroke: 2 })}</span>`;
    else if (Mini.LOOK) sk = '<span class="slot"></span>'; /* PER-71: no route line: an empty slot keeps the text column as wide as in every other row */
    return `<button class="${cls} two" data-id="${tr.id}">${img()}<span class="m"><b>${clean(noYear(tr.title))}</b>${live ? `<span class="atag">${esc(t(LIVET && LIVET.to < TODAY ? 'tagLast' : 'tagOn'))}</span>` : ''}<small><span class="nw">${esc(shortRange(tr.from, to))} ·</span> <span class="nw">${esc(t('nDays', nd))}</span></small></span>${sk}</button>`;
    return `<button class="${cls}" data-id="${tr.id}">${img()}<span class="m"><b>${clean(tr.title)}</b><small>${esc(rangeTxt(tr.from, to))}</small><small>${t('nDays', nd)}</small></span>${sk}</button>`;
  }
  function planRow() {
    const left = daysTo('2027-03-01'), on = mapMode === 'plan' ? 'on' : '', pp = PLAN.map(s => [s.lat, shL(s.lon)]);
    const sk = `<span class="skt plan">${sketch2(pp, true, 72, 48, { pad: 8, stroke: 2 })}</span>`;
    return `<button class="trip next ${on}" data-plan="1"><span class="ph">${I('globe', 22)}</span><span class="m"><b>${t('plan')}</b><span class="ptag">${esc(t('planned'))}</span><small>${esc(t('planShort', left))}</small></span>${sk}</button>`; /* PER-71: the short line fits one row on a phone */
    return `<button class="trip next ${on}" data-plan="1"><span class="ph">${I('globe', 22)}</span><span class="m"><b>${t('plan')}</b><small>${t('planShort', left)}</small></span>${sk}</button>`;
  }
  function tripsHTML() {
    const cur = TRIP.id;
    let h = PLAN && PLAN.length ? planRow() : '';
    const gy = [];INDEX.trips.forEach(tr => { const y = tr.from.slice(0, 4); let g = gy[gy.length - 1]; if (!g || g.y !== y) gy.push(g = { y, l: [] }); g.l.push(tr); });
    gy.forEach((g, gi) => {
      const rows = g.l.map(tr => tripRow(tr, cur)).join(''), body = rows;
      h += `<section class="ysec" data-y="${g.y}"><h3 class="yr">${g.y}</h3>${body}</section>`;
    });
    return h;
  }
  function renderTrips() {
    const pb = $('#pbody');
    pb.innerHTML = ('') + tripsHTML();
    bindTrips(pb, (id, el) => {
      if (id === '__plan') { openPlan(); return; }openTrip(id, el);
    }, true);
  }
  /* wire the rows of a trips list (tab or sheet); open(id, el) opens a trip, id '__plan' the plan */
  function bindTrips(root, open, inTab) {
    $$('[data-id]', root).forEach(b => {
      b.onclick = () => { b.blur(); open(b.dataset.id, b); };
      if (inTab) { b.addEventListener('mouseenter', () => tripHover(b.dataset.id)); b.addEventListener('mouseleave', () => tripHover(null)); }
    });
    const pl0 = $('[data-plan]', root); if (pl0) pl0.onclick = () => { pl0.blur(); open('__plan', pl0); };
    const yb = $('#yrbar', root);
    if (yb) {
      const years = $$('.ysec', root).map(x => x.dataset.y), pb = $('#pbody');
      yb.onclick = () => { openSheet(`<div class="shead"><h2>${esc(t('yearH'))}</h2></div><div class="yrlist">${years.map(y => `<button class="btn line" data-y="${y}">${y}</button>`).join('')}</div>`, null, 'yrsheet');
        $$('#sheet [data-y]').forEach(b => b.onclick = () => { popLayer(); const sec = $(`.ysec[data-y="${b.dataset.y}"]`, root); if (sec) setTimeout(() => { pb.scrollTo({ top: sec.offsetTop - yb.offsetHeight, behavior: reduced() ? 'auto' : 'smooth' }); $('#yrnow').textContent = b.dataset.y; }, 120); }); };
      pb.onscroll = () => { const secs = $$('.ysec', root); let cur = secs[0]; secs.forEach(s => { if (s.offsetTop - yb.offsetHeight - 8 <= pb.scrollTop) cur = s; }); const n = $('#yrnow'); if (n && cur) n.textContent = cur.dataset.y; };
    }
  }
  const tripsOpen = (id, el) => { if (id === '__plan') { openPlan(); return; } openTrip(id, el); };
  /* the list of all trips as its own full-height sheet */
  function openTripsSheet() {
    if (!TRIP) return; /* only the plan is public: there is no other trip to pick */
    const m = tripsMeta();
    openSheet(`<div class="shead tsh"><h2>${esc(t('tripsH'))}</h2><span class="muted">${esc(t('tripsSince', m.n, m.y))}</span><button class="round tsx" id="tsx" aria-label="${esc(t('close'))}">${I('x', 20, 2)}</button></div><div class="tsbody" id="tsb">${Mini.LOOK ? `<button class="allbtn" id="allGo"><i class="ph">${I('globe', 22)}</i><span><b>${esc(t('allMap'))}</b><small>${esc((() => { const tt = INDEX.trips.filter(x => (x.from || '') <= TODAY), cc = new Set(tt.flatMap(x => x.countries || [])); return t('nTrips', tt.length) + ' · ' + t('nLands', cc.size); })())}</small></span><i class="slot">${I('chevron-right', 18)}</i></button>` : ''}${tripsHTML()}</div>`, null, 'tripsheet');
    const root = $('#tsb'); bindTrips(root, (id, el) => { popLayer(); setTimeout(() => tripsOpen(id, el), 280); });
    $('#tsx').onclick = popLayer;
    const ag = $('#allGo'); if (ag) ag.onclick = () => { popLayer(); setTimeout(openAll, 280); };
  }
  /* the plan: decides what the sheet shows (: plan view */
  function openPlan() {
    const q = "b"; tab = 'plan';
    showPlan({ fly: true }); swap(() => { renderHead(); renderTab(); }, 1); collapse();
  }
  function renderPlanBody() {
    const pb = $('#pbody'), q = "b", left = daysTo('2027-03-01');
    const mon = s => new Date('2027-' + s.from + 'T12:00:00').toLocaleDateString(loc(), { month: 'long' });
    const back = LIVET ? `<button class="ghostlink" id="planBack">${I('arrow-left', 16, 2)}<span>${esc(t('backTo', LIVET.title))}</span></button>` : '';
    const all = PLAN.map((s2, i) => ({ ...s2, k: 'p' + i })).concat(OPTS.map((o, i) => ({ ...o, k: 'o' + i, opt: true }))).sort((a, b) => a.from.localeCompare(b.from) || (a.opt ? 1 : 0) - (b.opt ? 1 : 0));
    const wxs = s2 => s2.tx != null ? `<small>${Math.round(s2.tn)}–${deg(s2.tx)}</small>` : '';
    /* PER-73 (owner): when we expect to be where, and where we are now: dates and days per stop, the stop of today
       marked (earlier ones quieter), and the expected start and end of the whole trip on top */
    const iso = md => '2027-' + md, when = s2 => s2.from ? shortRange(iso(s2.from), iso(s2.to || s2.from)) : mon(s2);
    const stat = s2 => s2.opt || !s2.from ? '' : iso(s2.to || s2.from) < TODAY ? 'past' : iso(s2.from) <= TODAY ? 'now' : '';
    const ends = PLAN.filter(x => x.from), last = ends.reduce((m, x) => (x.to || x.from) > m ? (x.to || x.from) : m, ''), lf = (d, y) => new Date(iso(d) + 'T12:00:00').toLocaleDateString(loc(), y ? { day: 'numeric', month: 'long', year: 'numeric' } : { day: 'numeric', month: 'long' });
    /* PER-75 draft: the header already says 'ab 1. März 2027, in 89 Tagen'; the list starts with the span, not a third countdown */
    const span = ends.length ? `<span>${esc(uiT('planSpan', lf(ends[0].from), lf(last, 1), PLAN.length))}</span>` : '';
    const rows = all.map(s2 => { const st = stat(s2), cls = [s2.opt ? 'opt' : '', st].filter(Boolean).join(' ');
      return `<li${cls ? ` class="${cls}"` : ''}><button type="button" class="pgo" data-k="${s2.k}"${st === 'now' ? ' aria-current="location"' : ''}><span class="pn">${esc(s2.n)}${s2.opt ? ' <em>offen</em>' : ''}${st === 'now' ? ` <i class="nowtag">${esc(uiT('nowHere'))}</i>` : ''}${s2.k === 'p0' || s2.k === 'p' + (PLAN.length - 1) ? ` <i class="setag">${esc(uiT(s2.k === 'p0' ? 'planStart' : 'planEnd'))}</i>` : ''}<small>${esc(s2.opt ? s2.why || cName(s2.c) : cName(s2.c))}${!s2.opt && s2.d ? ' · ' + esc(t('nDays', s2.d)) : ''}</small></span><span class="pm">${esc(when(s2))}${wxs(s2)}</span></button></li>`; }).join('');
    pb.innerHTML = `<div class="planv"><div class="cd2">${span ? '' : `<b>${left > 0 ? t('planLeft', left) : esc(t('plan'))}</b>`}${span}</div><ul class="stops">${rows}</ul>${back}</div>`;
    { const cur = $('.stops li.now', pb); if (cur) requestAnimationFrame(() => { pb.scrollTop = Math.max(0, cur.offsetTop - 96); }); }
    const bk = $('#planBack');if (bk) bk.onclick = () => openTrip(LIVE);
    $$('.pgo', pb).forEach(b => b.onclick = () => { const x = all.find(y => y.k === b.dataset.k); if (x) { planGo([x.lat, shL(x.lon)], x.n, x.k === 'p0' ? uiT('planStart') : x.k === 'p' + (PLAN.length - 1) ? uiT('planEnd') : ''); $$('.pgo.on', pb).forEach(o => o.classList.remove('on')); b.classList.add('on'); } });
  }
  async function openTrip(id, src) {
    stopReplay(); userMoved = false;
    const tr = asLive(await Mini.trip(id));
    TRIP = tr; curIdx = tr.entries.length - 1; openIdx = -1; tab = 'days'; Object.keys(scrollMem).forEach(k => { scrollMem[k] = undefined; });
    /* the list crossfades while the map flies from the old trip to the new one (decides how) */
    swap(() => { renderHead(); renderDays(); buildTicks(); }, 1, 'trip', src);
    await showTrip({ fly: started }); renderHead(); rememberPos(TRIP.entries.length - 1);
    /* PER-59: showTrip already framed the whole trip; a refocus here saw the zoom of the trip it flies away from
       (>= 11) and zoomed into the last day, which for a finished trip is at home (Thailand opened on Lenzburg) */
    if (!desktop()) setSnap('mid', { refocus: false });
  }


  /* ==================== FERN-36 draft: ALLE REISEN ====================
     Every country we have been to, tinted; the selected trip's countries stronger; one photo pin per trip at the
     middle of its route; under the map (on the desktop to the right) every trip in a list by year, one tap opens it
     (PER-23, the owner picked draft B); a tap on a pin marks its row; 'Zurück' returns to the trip that was open. */
  let allLayer = null, allSel = null, allBack = null;
  /* PER-23: where a trip really was. The middle of the box around its route put Thailand near Dubai (the box holds the
     flight from home); now: the route point with the most other points within 300 km, and the part of the route
     within 1500 km of it (the trip without the way there and back) */
  /* PER-54: the server's centre counts every day, so one photo at the home airport cannot pull the pin away */
  function tripArea(R, c) {
    if (c) { const near = R.filter(b => Mini.dist(c, b) < 500); return L.latLngBounds(near.length ? near : [c]); }
    if (R.length < 3) return L.latLngBounds(R);
    let best = R[0], bn = -1;
    for (const a of R) { let n = 0; for (const b of R) if (Mini.dist(a, b) < 300) n++; if (n > bn) { bn = n; best = a; } }
    return L.latLngBounds(R.filter(b => Mini.dist(best, b) < 1500));
  }
  const allDone = tr => (tr.from || '') <= TODAY;
  function openAll() {
    stopReplay(); clearOverlays(); if (tripsLayer) { tripsLayer.remove(); tripsLayer = null; }
    mapMode = 'all'; allBack = TRIP && TRIP.id; document.body.classList.add('allv');
    const trips = INDEX.trips.filter(allDone), cc = [...new Set(trips.flatMap(t => t.countries || []))];
    map.setMinZoom(1); map.setWrap(true); map.setFull(true); map.setVisited([], cc, 'tint2'); /* FERN-43: tint the visited countries, as the legend says */
    allLayer = L.layerGroup().addTo(map);
    const pins = {}, spots = [];
    trips.forEach(tr => {
      const R = ROUTES[tr.id]; if (!R || R.length < 1) return;
      spots.push({ tr, ll: tr.center ? L.latLng(tr.center) : tripArea(R).getCenter() });
    });
    /* PER-63 (draft 4A): trips whose bubbles would touch become one photo bubble with a count (the newest trip's
       cover); tapping it zooms in until they part. Groups merge until no two bubbles touch, so Europe reads as a few
       bubbles instead of a pile of pins and cut names. */
    const pinLayer2 = L.layerGroup().addTo(allLayer);
    const labW = tr => 20 + 8 * plain(tr.title).length;
    const pinBox = g => [g.pt.x - 26, g.pt.y - 26, g.pt.x + 26, g.pt.y + 26];
    const labBox = g => { const w = labW(g.items[0].tr); return [g.pt.x - w / 2 + g.shift, g.pt.y + 24, g.pt.x + w / 2 + g.shift, g.pt.y + 52]; };
    const hit = (p, q) => p[0] < q[2] + 4 && q[0] < p[2] + 4 && p[1] < q[3] + 4 && q[1] < p[3] + 4;
    const drawPins = () => {
      pinLayer2.clearLayers(); Object.keys(pins).forEach(k => delete pins[k]);
      const groups = spots.map(s => ({ pts: [map.latLngToContainerPoint(s.ll)], items: [s], sel: s.tr.id === allSel }));
      groups.forEach(g => { g.pt = g.pts[0]; });
      for (let merged = true; merged;) {
        merged = false;
        for (let i = 0; i < groups.length && !merged; i++) for (let j = i + 1; j < groups.length && !merged; j++) {
          const a = groups[i], b = groups[j]; if (a.sel || b.sel || !hit(pinBox(a), pinBox(b))) continue;
          a.items.push(...b.items); a.pts.push(...b.pts); a.pt = a.pts.reduce((p, q) => p.add(q), L.point(0, 0)).divideBy(a.pts.length);
          groups.splice(j, 1); merged = true;
        }
      }
      /* a single trip shows its name below the bubble unless the name would touch another bubble or name; near the
         edge of the free map part the name moves inwards instead of being cut */
      const right = map.getSize().x - (desktop() ? 436 : 8), shown = [];
      groups.forEach(g => {
        g.shift = 0; g.lab = false; if (g.items.length > 1) return;
        const w = labW(g.items[0].tr), x = g.pt.x;
        if (x - w / 2 < 8) g.shift = 8 - (x - w / 2); else if (x + w / 2 > right) g.shift = right - (x + w / 2);
        const lb = labBox(g);
        g.lab = groups.every(o => o === g || !hit(lb, pinBox(o))) && shown.every(o => !hit(lb, labBox(o)));
        if (g.lab) shown.push(g);
      });
      groups.forEach(g => {
        g.items.sort((a, b) => (b.tr.from || '').localeCompare(a.tr.from || ''));
        const first = g.items[0].tr, many = g.items.length > 1, cov = first.cover ? Mini.img(first.cover, 160) : '';
        const ll = many ? map.containerPointToLatLng(g.pt) : g.items[0].ll, shift = g.shift;
        const m = L.marker(ll, { zIndexOffset: g.sel ? 1600 : 800, keyboard: true, title: many ? g.items.map(s => plain(s.tr.title)).join(', ') : plain(first.title), icon: L.divIcon({ className: 'allpin' + (many ? ' many' : '') + (!many && allSel === first.id ? ' sel' : ''), iconSize: [40, 40], iconAnchor: [20, 20],
          html: `<span class="ap">${cov ? `<img alt="" src="${esc(cov)}">` : I('map-pin', 18)}</span>${many ? `<span class="an">${g.items.length}</span>` : g.lab || g.sel ? `<span class="al"${shift ? ` style="margin-left:${Math.round(shift)}px"` : ''}>${clean(first.title)}</span>` : ''}` }) });
        m.on('click', () => {
          if (!many) { allPick(first.id, true); return; }
          const b = L.latLngBounds(g.items.map(s => s.ll));
          const z = Math.min(map.getBoundsZoom(b, false, L.point(120, 240)), 10);
          if (z > map.getZoom() + 0.5) fitB(b, { fly: true, duration: .8, maxZoom: 10, pads: allPads() });
          else allPick(first.id, true);
        });
        g.items.forEach(s => { pins[s.tr.id] = m; });
        m.addTo(pinLayer2);
      });
    };
    map.on('zoomend moveend', drawPins); allLayer._off = () => map.off('zoomend moveend', drawPins); allLayer._redraw = drawPins; drawPins();
    const n = trips.length, k = cc.length;
    let ui = $('#allui'); if (ui) ui.remove(); ui = document.createElement('div'); ui.id = 'allui';
    /* PER-63 (draft 4C): the list as photo cards by year, two in a row; the name without the year of its heading */
    const card = (tr, y) => {
      const to = tripTo(tr), name = plain(tr.title).replace(new RegExp('\\s+' + y + '$'), '') || plain(tr.title);
      return `<button class="allcard${tr.cover ? '' : ' nc'}" data-id="${esc(tr.id)}" data-y="${esc(y)}" aria-label="${esc(plain(tr.title) + ', ' + rangeTxt(tr.from, to))}">${tr.cover ? `<img alt="" loading="lazy" src="${esc(Mini.img(tr.cover, 640))}">` : `<span class="ph">${I('map-pin', 22)}</span>`}<span class="t"><b>${esc(name)}</b><small>${esc(t('nDays', nDays(tr.from, to)))}</small></span></button>`;
    };
    const years = [...new Set(trips.map(tr => (tr.from || '').slice(0, 4)).filter(Boolean))].sort().reverse();
    const list = `<div class="alllist" id="allstrip">${years.map(y => { const ys = trips.filter(tr => (tr.from || '').startsWith(y)); return `<h3>${y} <span>· ${ys.length}</span></h3><div class="allgrid">${ys.map(tr => card(tr, y)).join('')}</div>`; }).join('')}</div>`;
    ui.innerHTML = `<div class="allbar"><button class="btn light" id="allX">${I('arrow-left', 18, 2)}<span>${esc(t('back'))}</span></button>
        <div class="allh"><b>${esc(t('allT'))}</b><small>${esc(t('nTrips', n))} · ${esc(t('nLands', k))}</small></div>
        <div class="alleg"><span><i class="lv"></i>${esc(t('visited'))}</span><span><i class="ls"></i>${esc(t('selected'))}</span></div></div>
      ${list}`;
    document.body.appendChild(ui);
    $('#allX').onclick = () => closeAll();
    $$('.allcard', ui).forEach(c => c.onclick = () => closeAll(c.dataset.id));
    allLayer._pins = pins; allLayer._cc = cc;
    if (spots.length) fitB(L.latLngBounds(spots.map(sp => sp.ll)), { fly: true, duration: 1, maxZoom: 5, pads: allPads() });
  }
  /* the map part left free by the bar on top and the list (below on the phone, to the right on the desktop) */
  /* PER-63: room for a bubble (and its name) at the edges, so none sits half under the list */
  const allPads = () => desktop() ? { tl: [70, 100], br: [490, 70] } : { tl: [44, 100], br: [44, Math.round(innerHeight * 0.5) + 44] };
  function allPick(id, fromMap) {
    if (!allLayer) return; allSel = id; const tr = INDEX.trips.find(x => x.id === id); if (!tr) return;
    allLayer._redraw();
    map.setVisited(tr.countries || [], allLayer._cc, 'tint2');
    $$('#allstrip .allcard').forEach(c => c.classList.toggle('sel', c.dataset.id === id));
    const card = $(`#allstrip .allcard[data-id="${id}"]`); if (card && fromMap) card.scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'center' });
    const R = ROUTES[id]; if (R && R.length) fitB(tripArea(R, tr.center), { fly: true, duration: .8, maxZoom: 7, pads: allPads() });
  }
  function closeAll(openId) {
    if (allLayer) { allLayer._off(); allLayer.remove(); allLayer = null; } allSel = null; const ui = $('#allui'); if (ui) ui.remove();
    document.body.classList.remove('allv'); map.setWrap(false); map.setFull(false);
    openTrip(openId || allBack || LIVE);
  }
  /* ==================== HEADER, MAP PER TAB, DESKTOP ==================== */
  let tripsLayer = null, tripLines = {}, wxPill = null, mapKey = '', dataLeave = null, selTrip = null, hovT = 0;
  const worldTrips = () => INDEX.trips.filter(tr => ROUTES[tr.id] && ROUTES[tr.id].length > 1);
  function routeLine(id, style) {
    const pts = ROUTES[id], out = [pts[0]];
    for (let i = 1; i < pts.length; i++) { if (Mini.dist(pts[i - 1], pts[i]) > 400) out.push(...Mini.arc(pts[i - 1], pts[i], 0.12, 30).slice(1)); else out.push(pts[i]); }
    return L.polyline(out, { interactive: false, ...style });
  }
  function dataCleanup() {
    if (tripsLayer) { tripsLayer.remove(); tripsLayer = null; tripLines = {}; }
    if (wxPill) { wxPill.remove(); wxPill = null; }
    document.body.classList.remove('rz-cover', 'rz-map');
  }
  /* all trips at once, the current or hovered one in Brick */
  function tripsWorld() {
    tripsLayer = L.layerGroup().addTo(map); tripLines = {};
    worldTrips().forEach(tr => { const cur = tr.id === TRIP.id; tripLines[tr.id] = routeLine(tr.id, { weight: 2, color: cur ? AC() : cssv('--sv-line-strong'), opacity: 1 }).addTo(tripsLayer); });
    if (tripLines[TRIP.id]) tripLines[TRIP.id].bringToFront();
    map.setVisited(allCC(), allCC());
    const pts = worldTrips().flatMap(tr => ROUTES[tr.id]);
    fitB(L.latLngBounds(pts), { fly: true, duration: 1, maxZoom: 4 });
  }
  function tripHover(id) {
    const q = "b";
    { const hot = id || TRIP.id; Object.entries(tripLines).forEach(([k, l]) => l.setStyle({ color: k === hot ? AC() : cssv('--sv-line-strong') })); if (tripLines[hot]) tripLines[hot].bringToFront(); }
  }
  /* the map frames the selected trip; 'Reise öffnen' opens it */
  function tripPreviewBar() {
    const tr = INDEX.trips.find(x => x.id === selTrip); if (!tr) return '';
    const to = tripTo(tr);
    return `<div class="tprev" id="tprev"><span class="m"><b>${clean(tr.title)}</b><small>${esc(rangeTxt(tr.from, to))} · ${esc(t('nDays', nDays(tr.from, to)))}</small></span><button class="btn dark sm" id="tpOpen">${esc(t('openTrip'))}</button></div>`;
  }
  function tripPreview(id) {
    if (!INDEX.trips.find(x => x.id === id)) return;
    selTrip = id;
    if (tripsLayer) tripsLayer.remove(); tripsLayer = L.layerGroup().addTo(map);
    if (ROUTES[id] && ROUTES[id].length) { routeLine(id, { weight: 3, color: AC(), opacity: 1 }).addTo(tripsLayer); const P = nearPts(ROUTES[id]); fitB(L.latLngBounds(P), { fly: true, duration: .8, maxZoom: 11 }); }
    const pb = $('#pbody'); if (tab !== 'trips' || !pb) return;
    const old = $('#tprev', pb); if (old) { const tmp = document.createElement('div'); tmp.innerHTML = tripPreviewBar(); old.replaceWith(tmp.firstChild); bindPreview(pb); }
    $$('.trip.sel', pb).forEach(x => x.classList.remove('sel')); const row = $(`.trip[data-id="${id}"]`, pb); if (row) row.classList.add('sel');
  }
  function bindPreview(pb) { const b = $('#tpOpen', pb); if (b) b.onclick = () => openTrip(selTrip, $(`.trip[data-id="${selTrip}"]`, pb)); }
  /* what the map does on Wetter; on Reisen. Called after the tab content is built. */
  function dataMapTab() {
    document.body.dataset.tab = tab;
    const was = dataLeave; dataLeave = null;
    if (!started || mapMode !== 'trip' || !thread) return;
    const key = tab + TRIP.id;
    if (tab === 'weather' || tab === 'trips') { if (key === mapKey) return; mapKey = key; } else mapKey = '';
    dataCleanup();
    const restore = () => { applyVisited(); if (openIdx >= 0) focusDay(openIdx); else { const fr = overviewFrame(); fitB(fr.b, { fly: true, pads: fr.pads, maxZoom: fr.maxZoom }); } };
    if (tab === 'weather' && TRIP.id === LIVE && wxPlace()) {
      const e = wxPlace();
      focusLL(e.ll, 8, { duration: .6 });
      fetchWx().then(d => {
        if (tab !== 'weather' || wxPill) return; const c = d && d.current, w = e.weather, code = c ? c.weather_code : w && w.code, tp = c ? c.temperature_2m : w && w.tempMax;
        wxPill = L.marker(e.ll, { interactive: false, zIndexOffset: 1200, icon: L.divIcon({ className: 'wxpw', html: `<span class="wxpill">${deg(tp)} ${esc(wxText(code))}</span>`, iconSize: [0, 0] }) }).addTo(map);
      });
    } else if (tab === 'trips') {
      tripsWorld();
    } else if ((was === 'trips') || (was === 'weather')) restore();
  }
  /* header: called at the end of renderHead */
  function dataHead() {
    document.body.dataset.tab = tab;
    const tt = $('#title'), trTab = $('#tabs [data-t=trips]');
    trTab.hidden = true;placeTabInd();
    tt.innerHTML = `<button type="button" class="ttb" aria-haspopup="dialog"><span class="ttt">${esc(tt.textContent)}</span>${I('chevron-down', 16, 2)}</button>`;tt.removeAttribute('role');tt.removeAttribute('tabindex');tt.removeAttribute('aria-haspopup');
    tt.onclick = openTripsSheet;tt.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openTripsSheet(); } };
    if (tab !== 'trips' && (tripsLayer || document.body.classList.contains('rz-cover'))) { if (tripsLayer) { tripsLayer.remove(); tripsLayer = null; tripLines = {}; } document.body.classList.remove('rz-cover', 'rz-map'); }
    dockLabel();
  }
  /* ---------- desktop (timeline, panel) and the buttons the options add ---------- */
  function dockLabel() {
    const e = TRIP && TRIP.entries[curIdx]; if (!e) return;
    const no = Mini.LOOK ? dayInTxt(e) /* one day count everywhere: calendar days, as in the header (PER-59) */ : dayNoTxt(e), a = $('#sdNo'), b = $('#stLbl');
    if (a) a.textContent = `${fd(e.date)} · ${no}`; if (b) b.textContent = no;
  }
  function dataInit() {
    const mirror = () => { const h = $('#replay').innerHTML; ['#sdPlay', '#stPlay'].forEach(s => { const b = $(s); if (b) b.innerHTML = h; }); document.body.classList.toggle('rplay', replaying); };
    {
      const sc = $('#scrub'); sc.insertAdjacentHTML('afterbegin', `<button id="sdPlay" class="round" aria-label="${esc(t('play'))}"></button>`); sc.insertAdjacentHTML('beforeend', '<span id="sdNo"></span>');
      $('#sdPlay').onclick = () => $('#replay').click();
    }
    new MutationObserver(mirror).observe($('#replay'), { childList: true });mirror();new MutationObserver(dockLabel).observe($('#dayno'), { childList: true, characterData: true, subtree: true });
    dockLabel();
  }

  /* ---------- scrubber (desktop) ---------- */
  (function () {
    const tr = $('#scrubTrack'); let dragging = false;
    const build = () => { $$('.tick', tr).forEach(x => x.remove()); if (!TRIP) return; const n = TRIP.entries.length; for (let i = 0; i < n; i++) { const x = document.createElement('i'); x.className = 'tick'; x.style.left = (n > 1 ? i / (n - 1) : 0) * 100 + '%'; tr.appendChild(x); } };
    buildTicks = build;
    const at = e => { const r = tr.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1); };
    const apply = e => {
      if (!thread || mapMode !== 'trip') return; stopReplay();
      const n = TRIP.entries.length, x = at(e) * (n - 1); thread.setDay(x); updateDayUI(x, false);
      const i = Math.round(x), en = TRIP.entries[i]; const tip = $('#scrubTip'); tip.textContent = `${t('dayN', dayNo(en))}, ${fd(en.date)}`; tip.style.left = at(e) * 100 + '%'; tip.hidden = false;
      const row = rowEls[i]; if (row && tab === 'days') { ignoreUntil = performance.now() + 150; $('#pbody').scrollTop = row.offsetTop - 4; }
      const ll = thread.headLatLng(), p = pads(), sz = map.getSize(), pt = map.latLngToContainerPoint(ll);
      if (pt.x < p.tl[0] || pt.x > sz.x - p.br[0] || pt.y < p.tl[1] || pt.y > sz.y - p.br[1]) map.panTo(ll, { animate: false });
    };
    tr.addEventListener('pointerdown', e => { dragging = true; tr.setPointerCapture(e.pointerId); apply(e); });
    tr.addEventListener('pointermove', e => { if (dragging) apply(e); });
    tr.addEventListener('pointerup', () => { if (!dragging) return; dragging = false; selectDay(Math.round(thread.day), false); setTimeout(() => { $('#scrubTip').hidden = true; }, 700); });
    $('#scrubTip').hidden = true;
    $('#scrubHandle').addEventListener('keydown', e => { if (!/Arrow/.test(e.key)) return; e.preventDefault(); selectDay(clamp(curIdx + (e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : -1), 0, TRIP.entries.length - 1), true); });
  })();

  /* ---------- gallery: swipe, swipe down to close, double tap to zoom ---------- */
  /* PER-70: the gallery asks for the copy the screen needs (a phone: 1280 px), not always the 2000 px one */
  const lbW = () => Math.round(Math.min(2000, Math.max(innerWidth, innerHeight * 0.75) * (devicePixelRatio || 1)));
  /* PER-147: the film in the dark photo layer, playing at once with its sound; Back, Escape or the cross close it */
  function openFilm(f) {
    const lb = $('#lb'), u = Api.film(f);
    lb.style.background = ''; lb.classList.remove('hasStrip');
    lb.innerHTML = `<button id="lbClose" aria-label="${t('close')}">${I('x', 24, 1.8)}</button><div class="filmv"><video controls autoplay playsinline preload="auto"${u.poster ? ` poster="${esc(u.poster)}"` : ''} src="${esc(u.src)}"></video></div>`;
    showEl(lb); pushLayer(() => { const v = $('video', lb); if (v) v.pause(); hideEl(lb, () => { lb.innerHTML = ''; }); });
    $('#lbClose').onclick = popLayer;
  }
  function lightbox(media, k, origin) {
    const lb = $('#lb');let cur = k, z = 1, px = 0, py = 0;
    lb.style.background = '';
    /* caption + meta + 'Auf der Karte' */
    const capHTML = m => `<div class="cap"><div class="c1">${clean(m.caption)}</div>${m.meta ? `<div class="c2">${esc(m.meta)}</div>` : ''}${m.ll ? `<button type="button" class="onmap">${I('map-pin', 16, 2)}${esc(uiT('onMap'))}</button>` : ''}</div>`;
    const ovHTML = m => '';
    const dotsHTML = j => '';
    /* PER-64 (draft 5D): a strip with every photo of the day under the photo; the open one is marked, a tap jumps to it */
    const stripHTML = media.length > 1 ? `<div id="lbStrip" role="group" aria-label="${esc(t('nPhotos', media.length))}">${media.map((m, i) => `<button type="button" data-j="${i}" aria-label="${m.vid ? t('video') : t('photo')} ${i + 1}">${m.vid ? `<video class="fi ld" preload="metadata" muted playsinline src="${esc(Api.video(m.src))}#t=0.1"></video><i class="vp">${I('play', 12, 2.4)}</i>` : `<img${FI} width="64" height="64" loading="lazy" decoding="async" src="${Mini.img(m.src, 160)}" alt="" draggable="false">`}</button>`).join('')}</div>` : '';
    const navB = (id, side, ic, lab) => `<button class="lbn" id="${id}"${side ? ` style="${side}"` : ''} aria-label="${lab}">${I(ic, 24)}</button>`;
    lb.innerHTML = `<button id="lbClose" aria-label="${t('close')}">${I('x', 24, 1.8)}</button>${'<div id="lbCount"></div>'}
      ${navB('lbPrev', 'left:16px', 'chevron-left', t('lbPrev')) + navB('lbNext', 'right:16px', 'chevron-right', t('lbNext'))}
      <div id="lbTrack">${media.map((m, i) => `<div class="slide"><div class="ph">${m.vid ? `<video class="fi ld" controls playsinline preload="metadata" src="${esc(Api.video(m.src))}"></video>` : `<img${FI} ${i === k ? 'fetchpriority="high"' : Math.abs(i - k) < 2 ? '' : 'loading="lazy"'} decoding="async" src="${Mini.img(m.src, lbW())}" alt="" draggable="false">`}${ovHTML(m)}</div>${dotsHTML(i)}${capHTML(m)}</div>`).join('')}</div>
      ${stripHTML}`;
    lb.classList.toggle('hasStrip', !!stripHTML);
    showEl(lb);
    const tr = $('#lbTrack'), ph = () => $$('.slide .ph', tr)[cur], step = () => $('.slide', tr).offsetWidth + (parseFloat(getComputedStyle(tr).columnGap) || 0);
    if (origin && !reduced()) growFrom(origin, ph());
    const setT = (el, anim) => { if (!el) return; el.style.transition = anim ? 'transform .22s cubic-bezier(.2,.8,.2,1)' : 'none'; el.style.transform = z > 1 ? `translate(${px}px,${py}px) scale(${z})` : (py ? `translateY(${py}px) scale(${1 - Math.min(py, 400) / 2400})` : ''); };
    const resetZoom = () => { if (z === 1 && !py) return; z = 1; px = py = 0; setT(ph(), true); tr.classList.remove('zoomed'); };
    const strip = $('#lbStrip'), mark = smooth => { if (!strip) return; const bs = $$('button', strip);
      bs.forEach((b, j) => { b.classList.toggle('on', j === cur); if (j === cur) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); });
      const b = bs[cur]; if (b) strip.scrollTo({ left: b.offsetLeft - (strip.clientWidth - b.offsetWidth) / 2, behavior: smooth && !reduced() ? 'smooth' : 'auto' }); };
    const upd = () => { const c = clamp(Math.round(tr.scrollLeft / step()), 0, media.length - 1); if (c !== cur) { cur = c; z = 1; px = py = 0; $$('.slide .ph', tr).forEach(e => { e.style.transform = ''; }); tr.classList.remove('zoomed'); mark(true); } $('#lbCount').textContent = `${cur + 1} / ${media.length}`;
      /* PER-59: no arrow where there is nothing to go to (none at all on 1 / 1) */
      $('#lbPrev').classList.toggle('off', cur <= 0); $('#lbNext').classList.toggle('off', cur >= media.length - 1); };
    tr.style.scrollBehavior = 'auto';tr.scrollLeft = k * step();upd();mark(false);tr.style.scrollBehavior = '';
    tr.addEventListener('click', e => { /* tap the band to hide it; 'Auf der Karte' closes the gallery and pans to the photo */
      const ov = e.target.closest('.ov'); if (ov) { ov.classList.toggle('off'); return; }
      const b = e.target.closest('.onmap'); if (!b) return; const m = media[$$('.slide', tr).indexOf(b.closest('.slide'))]; if (!m || !m.ll) return;
      popLayer(); setTimeout(() => { setSnap('mid', { refocus: false }); focusLL(m.ll, 15); }, 120);
    });
    tr.addEventListener('scroll', upd, { passive: true });
    const go = d => { resetZoom(); tr.scrollTo({ left: clamp(cur + d, 0, media.length - 1) * step(), behavior: reduced() ? 'auto' : 'smooth' }); };
    $('#lbPrev').onclick = () => go(-1);$('#lbNext').onclick = () => go(1);
    if (strip) strip.onclick = e => { const b = e.target.closest('button[data-j]'); if (b) go(+b.dataset.j - cur); };
    const key = e => { if (e.key === 'ArrowLeft') go(-1); if (e.key === 'ArrowRight') go(1); };
    document.addEventListener('keydown', key);
    let pt = null, lastTap = null;
    const zoomAt = (x, y) => {
      const el = ph(); if (!el) return; const r = el.getBoundingClientRect();
      if (z > 1) { resetZoom(); return; }
      z = 2.6; const mxp = r.width * (z - 1) / 2, myp = r.height * (z - 1) / 2;
      px = clamp(-(x - (r.left + r.width / 2)) * (z - 1), -mxp, mxp); py = clamp(-(y - (r.top + r.height / 2)) * (z - 1), -myp, myp);
      tr.classList.add('zoomed'); setT(el, true);
    };
    tr.addEventListener('pointerdown', e => { if (e.target.closest('button') || !e.isPrimary) return; pt = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), mode: '', sx: px, sy: py, dy: 0, v: 0, ly: e.clientY, lt: performance.now() }; });
    tr.addEventListener('pointermove', e => {
      if (!pt || e.pointerId !== pt.id) return; const dx = e.clientX - pt.x, dy = e.clientY - pt.y;
      if (!pt.mode) { if (Math.hypot(dx, dy) < 8) return; pt.mode = z > 1 ? 'pan' : dy > 0 && Math.abs(dy) > Math.abs(dx) * 1.2 ? 'down' : 'x'; if (pt.mode === 'down') { try { tr.setPointerCapture(e.pointerId); } catch (x) {} } }
      if (pt.mode === 'pan') { const el = ph(), r = el.getBoundingClientRect(), mxp = r.width / z * (z - 1) / 2, myp = r.height / z * (z - 1) / 2; px = clamp(pt.sx + dx, -mxp, mxp); py = clamp(pt.sy + dy, -myp, myp); setT(el, false); }
      if (pt.mode === 'down') { pt.dy = dy; py = dy; const nw = performance.now(); pt.v = (e.clientY - pt.ly) / Math.max(1, nw - pt.lt); pt.ly = e.clientY; pt.lt = nw; setT(ph(), false); lb.style.background = `rgba(14,15,18,${1 - Math.min(1, dy / 420)})`; }
    });
    const up = e => {
      if (!pt || e.pointerId !== pt.id) return; const p = pt; pt = null;
      if (p.mode === 'down') { if (p.dy > 110 || p.v > 0.6) { popLayer(); } else { py = 0; setT(ph(), true); lb.style.background = ''; } return; }
      if (!p.mode && performance.now() - p.t < 300 && e.target.closest('.ph')) {
        const now = performance.now();
        if (lastTap && now - lastTap.t < 320 && Math.hypot(lastTap.x - e.clientX, lastTap.y - e.clientY) < 30) {
          lastTap = null;zoomAt(e.clientX, e.clientY);
        } else lastTap = { t: now, x: e.clientX, y: e.clientY };
      }
    };
    tr.addEventListener('pointerup', up);tr.addEventListener('pointercancel', e => { if (pt && e.pointerId === pt.id) { pt = null; py = 0; setT(ph(), true); lb.style.background = ''; } });
    pushLayer(() => { hideEl(lb, () => { lb.innerHTML = ''; lb.style.background = ''; }); document.removeEventListener('keydown', key); });
    $('#lbClose').onclick = popLayer;$('#lbClose').focus({ preventScroll: true });
  }

  /* ---------- sheets: name, account, sync ---------- */
  /* cls: extra class on the sheet (sync = fixed height), noVeil: no scrim (where only one panel is ever visible) */
  function openSheet(html, onClose, cls, noVeil) {
    const sh = $('#sheet'), fresh = sh.hidden || !sh.classList.contains('open');
    sh.className = cls || ''; sh.innerHTML = html; showEl(sh); if (!noVeil) showEl($('#veil'));
    if (fresh) pushLayer(() => { hideEl(sh, () => { sh.innerHTML = ''; sh.style.transitionDelay = ''; }); hideEl($('#veil')); onClose && onClose(); });
  }
  /* the photo grows from the tapped thumbnail (FLIP, 250 ms) */
  function growFrom(origin, ph) {
    const img = $('img', ph); if (!img) return;
    const go = () => { const a = origin.getBoundingClientRect(), b = ph.getBoundingClientRect(); if (!a.width || !b.width) return;
      ph.animate([{ transformOrigin: '0 0', transform: `translate(${a.left - b.left}px,${a.top - b.top}px) scale(${a.width / b.width},${a.height / b.height})` }, { transformOrigin: '0 0', transform: 'none' }], { duration: 250, easing: EASE }); };
    if (img.complete && img.naturalWidth) go(); else (img.decode ? img.decode() : Promise.resolve()).then(go, go);
  }
  $('#veil').onclick = popLayer;
  $('#pbody').addEventListener('focusin', e => { if (desktop() || !e.target.matches(':focus-visible')) return; const r = e.target.getBoundingClientRect(); if (r.bottom > innerHeight - 16 || r.top < (sheetTop || 0)) { if (snap !== 'full') setSnap('full', { refocus: false }); setTimeout(() => e.target.scrollIntoView({ block: 'nearest' }), 260); } });
  function accSheet() {
    /* how it closes, how the choices look, how languages are named, theme list, what a guest sees */
    const who = S.guest ? S.guest.name : myName(), nm = esc(who), rows = false;
    const own = { de: 'Deutsch', en: 'English', hu: 'Magyar' }, inUi = l => uiT('ln')[S.lang][l];
    const lname = l => own[l];
    const themes = ['auto', 'light', 'dark'];
    const thName = th => th === 'auto' ? uiT('auto') : th === 'dark' ? t('dark') : t('light');
    const opt = (attr, v, label, sub) => `<button ${attr}="${v}"${''}>${label}</button>`;
    const grp = (id, lab, inner) => `<label>${lab}</label><div class="${'seg'}" id="${id}" role="${'group'}" aria-label="${lab}">${inner}</div>`;
    const langHTML = grp('sLang', t('lang'), ['de', 'en', 'hu'].map(l => opt('data-l', l, lname(l), '')).join(''));
    const fsHTML = grp('sFs', t('fsL'), [['n', t('fsN')], ['l', t('fsLg')], ['xl', t('fsXl')]].map(([v, l]) => opt('data-fs', v, l)).join(''));
    const themeHTML = themes.length ? grp('sTheme', t('theme'), themes.map(th => opt('data-th', th, thName(th))).join('')) : '';
    const head = `<h2>${nm}</h2>` + (`<div class="muted">${esc(uiT('guestSub'))}</div>`);
    const mailLine = S.guest && S.guest.email ? `<div class="muted amail">${esc(S.guest.email)} · ${esc(t('until', new Date(S.guest.until || Date.now() + 31536000000).toLocaleDateString(loc(), { day: 'numeric', month: 'long', year: 'numeric' })))}</div>` : '';
    const outT = t('out'), canOut = !!S.guest && !S.local;
    const foot = (canOut ? `<button type="button" class="lout" id="lo">${outT}</button>` : '');
    const x = `<button type="button" class="sclose" id="sx2" aria-label="${t('close')}">${I('x', 24, 1.8)}</button>`;
    openSheet(`${x}${head.replace(/<div class="muted">[^<]*<\/div>/, '')}${mailLine}${langHTML}${fsHTML}${themeHTML}${foot}
      <div class="by"><img src="lib/brand/logo/mark.svg" width="16" height="16" alt=""><span>${t('by')}</span></div>`, null, 'acc');
    const selTh = S.theme || ('auto');
    $$('#sTheme button').forEach(b => { b.classList.toggle('on', b.dataset.th === selTh); b.onclick = () => { setTheme(b.dataset.th); $$('#sTheme button').forEach(x2 => x2.classList.toggle('on', x2 === b)); }; });
    $$('#sFs button').forEach(b => { b.classList.toggle('on', b.dataset.fs === (S.fs || 'l')); b.onclick = () => { S.fs = b.dataset.fs; save(); document.documentElement.dataset.fs = S.fs; $$('#sFs button').forEach(x2 => x2.classList.toggle('on', x2 === b)); placeTabInd(); }; });
    $$('#sLang button').forEach(b => { b.classList.toggle('on', b.dataset.l === S.lang); b.onclick = () => { S.lang = b.dataset.l; save(); refreshAll(); accSheet(); }; });
    $$('.rrow').forEach(b => b.setAttribute('role', 'radio'));$$('.rrow').forEach(b => b.setAttribute('aria-checked', b.classList.contains('on')));
    const lo = $('#lo');if (lo) lo.onclick = async () => {
      lo.disabled = true; try { await Api.signout(); } catch (e) { lo.disabled = false; return; }
      if (S.guest && S.guest.email) S.known = { name: S.guest.name, email: S.guest.email }; S.guest = null; S.until = 0; save(); popLayer();
      if (window.caches) caches.keys().then(ks => ks.forEach(k => caches.delete(k))).catch(() => {}); /* no guest-only photos or days left behind */
      await loadData(); applyAccess(); /* the landing comes back; guest-only data is dropped */
    };
    if ($('#lx')) $('#lx').onclick = popLayer;if ($('#sx2')) $('#sx2').onclick = popLayer;
    { /* drag the sheet down to close it */
      const sh = $('#sheet'); let y0 = null, dy = 0;
      sh.ontouchstart = e => { if (sh.scrollTop <= 0 && e.touches.length === 1) { y0 = e.touches[0].clientY; dy = 0; } };
      sh.ontouchmove = e => { if (y0 == null) return; dy = e.touches[0].clientY - y0; if (dy > 0 && !desktop()) { sh.style.transition = 'none'; sh.style.translate = `0 ${dy}px`; } };
      sh.ontouchend = () => { if (y0 == null) return; y0 = null; sh.style.transition = ''; if (dy > 90 && !desktop()) { sh.style.translate = '0 100%'; popLayer(); setTimeout(() => { sh.style.translate = ''; }, 400); } else sh.style.translate = ''; };
    }
  }
  $('#acc').onclick = () => looking ? toSignIn() : accSheet();
  /* ---------- theme: dark by default, light on request; the map follows ---------- */
  const curTheme = () => document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
  function setTheme(th) {
    const d = document.documentElement; S.theme = th; save();
    d.classList.add('tw'); d.dataset.theme = th === 'auto' ? (matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light') : th; setTimeout(() => d.classList.remove('tw'), 360);
    map.restyle();
    if (stranger()) teaser(); else if (mapMode === 'plan') showPlan({ keep: true }); else showTrip({ keep: true });
  }
  $('#hintX').onclick = () => dismissHint();
  $('#grab').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSnap(snap === 'mid' ? 'full' : 'mid'); } });

  /* ---------- landing for strangers ---------- */
  /* the project line and the mark sit behind an info button on the landing */
  $('#lInfo').onclick = () => openSheet(`<h2>${esc(uiT('info'))}</h2><p class="muted">${esc(t('by'))}</p><div class="by big"><img src="lib/brand/logo/mark.svg" width="24" height="24" alt=""><span>severin.io</span></div><div class="acts2"><button class="btn line" id="lix">${t('close')}</button></div>`);
  /* ==================== r7 SIGN-IN (owner F): personal, by e-mail ====================
     1. first name + e-mail -> 'Code schicken'. 2. the mail holds a 6-digit code and a link; either signs in.
     Signed in for 365 days (the server's session cookie). Coming back after that: 'Willkommen zurück, Anna' and one
     button 'Neuen Link schicken'. api/auth/start, api/auth/verify; the mailed link comes back as ?signin= (whoAmI). */
  const EM = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const maskMail = m => { const [u, d] = m.split('@'); return (u.length <= 2 ? u[0] + '…' : u.slice(0, 2) + '…') + '@' + d; };
  /* steps: choice (two buttons), mail (e-mail only), start (invite link: first name + e-mail), code, back */
  /* inv: only invited addresses get a mail (api/auth/me 'allow'; the server answers the same either way) */
  let inv = true;
  let authStep = 'choice', authFrom = 'mail', authTo = null, resendT = 0, authBusy = false, acT = 0, peek = false;
  const authMsg = txt => { const m = $('#amsg'); if (!m) return; m.classList.add('bad'); m.innerHTML = I('circle-alert', 16, 2) + `<span>${esc(txt)}</span>`; };
  const authErr = e => e.status === 429 ? uiT('tooMany') : e.status === 0 ? uiT('offline') : uiT('sendFail');
  /* ask the server for a code; true when the mail is on its way */
  async function sendCode(name, email, btn, msg) {
    if (authBusy) return false; authBusy = true; if (btn) btn.disabled = true;
    try { await Api.start(name, email, S.lang, INVITE); return true; }
    catch (e) { if (e.status === 400) msg(uiT('mailBad'), true, '#amail'); else msg(authErr(e), true); return false; }
    finally { authBusy = false; if (btn) btn.disabled = false; }
  }
  /* after a sign-in: load what a reader may see and open it */
  async function afterSignIn() { authStep = 'choice'; looking = false; stopReplay(); await loadData(); applyAccess(); }
  /* PER-72 (owner, iPhone): with the keyboard open iOS pushed the e-mail field up under the browser bar. While a field of
     the sign-in panel has the focus and the keyboard covers the screen, the panel fills exactly the part that is still
     visible (the visual viewport), the big title steps aside and the field with its label and the send button below it
     scrolls into the middle of that part (when all of it does not fit: the field at the top). iOS also scrolls the page
     under the keyboard (offsetTop > 0): the panel follows that, so it always sits in the visible part. */
  function kbFit() {
    const vv = window.visualViewport, land = $('#landing'); if (!vv || !land) return;
    const el = document.activeElement, kb = innerHeight - vv.height, open = !desktop() && !land.hidden && kb > 120 && !!el && land.contains(el) && el.matches('input, textarea');
    document.documentElement.classList.toggle('kbopen', open);
    land.style.top = open ? Math.round(vv.offsetTop) + 'px' : ''; land.style.bottom = open ? Math.round(Math.max(0, innerHeight - vv.offsetTop - vv.height)) + 'px' : '';
    if (open) requestAnimationFrame(() => {
      const ln = $('.ln', land), f = el.form, lab = el.id && f ? f.querySelector(`label[for="${el.id}"]`) : null, go = f ? f.querySelector('button[type=submit]') : null;
      const r = el.getBoundingClientRect(), b = ln.getBoundingClientRect(), top = Math.min(r.top, lab ? lab.getBoundingClientRect().top : r.top), bot = Math.max(r.bottom, go ? go.getBoundingClientRect().bottom : r.bottom);
      ln.scrollTop += bot - top <= b.height - 24 ? (top + bot) / 2 - (b.top + b.height / 2) : top - b.top - 12;
    });
  }
  if (window.visualViewport) { visualViewport.addEventListener('resize', kbFit); visualViewport.addEventListener('scroll', kbFit); }
  document.addEventListener('focusin', () => setTimeout(kbFit, 60)); document.addEventListener('focusout', () => setTimeout(kbFit, 60));
  function authRender(dir) {
    const box = $('#auth'); if (!box) return; const k = S.known;
    let h = '';
    if (authStep === 'code') h = `<form id="af2" class="af" novalidate>
        <p class="alead">${t('codeSent', esc(maskMail(authTo.email)))}</p>
        <label for="acode">${esc(t('codeLbl'))}</label>
        <div class="arow"><input id="acode" class="acode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]*" placeholder="123456"><button class="btn dark" type="submit">${esc(t('signInB'))}</button></div>
        <div class="amsg" id="amsg" role="status"></div>
        <div class="alinks"><button type="button" class="tlink" id="aresend">${esc(t('resendB'))}</button><button type="button" class="tlink" id="aback">${esc(t('otherMail'))}</button></div>
        ${inv && !INVITE ? `<p class="afine">${esc(uiT('noMailInv'))}</p>` : ''}
      </form>`;
    else if (authStep === 'back' && k) h = `<form id="af3" class="af" novalidate>
        <p class="alead">${t('welcomeBack', esc(k.name), esc(maskMail(k.email)))}</p>
        <div class="amsg" id="amsg" role="status"></div>
        <button class="btn dark full" type="submit">${esc(t('newLinkB'))}</button>
        <div class="alinks"><button type="button" class="tlink" id="anot">${esc(t('notMe', k.name))}</button></div>
      </form>`;
    else if (authStep === 'choice') h = `<div class="af achoice">
        <button class="btn dark full" type="button" id="aIn">${esc(t('signInB'))}</button>
        <button class="btn line full" type="button" id="aPeek">${I('map', 20, 2)}<span>${esc(uiT('peekB'))}</span></button>
        <p class="afine">${esc(uiT(inv ? 'choiceFineInv' : 'choiceFine'))}</p>
      </div>`;
    else if (authStep === 'mail') h = `<form id="af4" class="af" novalidate>
        ${inv ? `<p class="ionly">${I('lock', 16, 2)}<span>${esc(uiT('inviteOnly'))}</span></p>` : ''}
        <p class="alead">${esc(uiT(inv ? 'mailLeadInv' : 'mailLead'))}</p>
        <label for="amail">${esc(t('emailL'))}</label><input id="amail" required type="email" inputmode="email" autocomplete="email" autocapitalize="none" spellcheck="false" placeholder="${esc(t('mailPh'))}" value="${esc(authTo ? authTo.email : '')}">
        <div class="amsg" id="amsg" role="status"></div>
        <button class="btn dark full" type="submit">${esc(t('sendCodeB'))}</button>
        <p class="afine">${esc(t('codeFine'))}</p>
        ${inv ? `<p class="afine">${esc(uiT('askInvite'))}</p>` : ''}
        <div class="alinks"><button type="button" class="tlink" id="aback2">${esc(uiT('backB'))}</button></div>
      </form>`;
    else h = `<form id="af1" class="af" novalidate>
        <label for="aname">${esc(t('first'))}</label><input id="aname" required type="text" autocomplete="given-name" maxlength="30" placeholder="${esc(uiT('namePh'))}" value="${esc(authTo ? authTo.name : '')}">
        <label for="amail">${esc(t('emailL'))}</label><input id="amail" required type="email" inputmode="email" autocomplete="email" autocapitalize="none" spellcheck="false" placeholder="${esc(t('mailPh'))}" value="${esc(authTo ? authTo.email : '')}">
        <div class="amsg" id="amsg" role="status"></div>
        <button class="btn dark full" type="submit">${esc(t('sendCodeB'))}</button>
        <p class="afine">${esc(t('codeFine'))}</p>
        ${INVITE ? `<p class="afine invnote">${I('info', 16, 2)}<span>${esc(uiT('inviteNote'))}</span></p>` : ''}
      </form>`;
    const old = box.firstElementChild, ln = $('.ln'), h0 = ln.offsetHeight;
    box.innerHTML = h; const h1 = ln.offsetHeight;
    if (dir && !reduced()) { ln.animate([{ height: h0 + 'px' }, { height: h1 + 'px' }], { duration: 220, easing: EASE }); fade(box.firstElementChild, [{ opacity: 0, transform: `translateX(${dir * 16}px)` }, { opacity: 1, transform: 'none' }], 220); }
    void old;
    const msg = (txt, bad = true, field) => { const m = $('#amsg'); $$('#auth input').forEach(i => { i.removeAttribute('aria-invalid'); i.removeAttribute('aria-describedby'); }); if (txt && bad && field) { const f = $(field); f.setAttribute('aria-invalid', 'true'); f.setAttribute('aria-describedby', 'amsg'); } m.classList.toggle('bad', bad); m.innerHTML = txt ? (bad ? I('circle-alert', 16, 2) : I('check', 16, 2)) + `<span>${esc(txt)}</span>` : ''; };
    if (authStep === 'choice') {
      $('#aIn').onclick = () => { authStep = 'mail'; authRender(1); setTimeout(() => $('#amail') && $('#amail').focus({ preventScroll: true }), 240); };
      $('#aPeek').onclick = () => setPeek(true);
    } else if (authStep === 'mail') {
      $('#af4').onsubmit = async e => { e.preventDefault(); const m = $('#amail').value.trim();
        if (!EM.test(m)) { msg(uiT('mailBad'), true, '#amail'); $('#amail').focus(); return; }
        if (!await sendCode('', m, $('#af4 button[type=submit]'), msg)) return;
        authTo = { name: '', email: m }; authFrom = 'mail'; authStep = 'code'; authRender(1); setTimeout(() => $('#acode') && $('#acode').focus({ preventScroll: true }), 240); };
      $('#amail').addEventListener('input', () => msg(''));
      $('#aback2').onclick = () => { authStep = 'choice'; authRender(-1); };
    } else if (authStep === 'start') {
      $('#af1').onsubmit = async e => { e.preventDefault(); const n = plain($('#aname').value), m = $('#amail').value.trim();
        if (!n) { msg(t('needName'), true, '#aname'); $('#aname').focus(); return; }
        if (!EM.test(m)) { msg(uiT('mailBad'), true, '#amail'); $('#amail').focus(); return; }
        if (!await sendCode(n, m, $('#af1 button[type=submit]'), msg)) return;
        authTo = { name: n, email: m }; authFrom = 'start'; authStep = 'code'; authRender(1); setTimeout(() => $('#acode') && $('#acode').focus({ preventScroll: true }), 240); };
      $$('#af1 input').forEach(i => i.addEventListener('input', () => msg('')));
    } else if (authStep === 'code') {
      const ok = async () => {
        const v = $('#acode').value; if (authBusy || v.length !== 6) return; authBusy = true;
        try { signedIn(await Api.verify(authTo.email, v)); }
        catch (e) { authBusy = false; msg(e.status === 401 ? uiT('codeWrong') : authErr(e), true, '#acode'); $('#acode').select(); return; }
        authBusy = false; afterSignIn();
      };
      $('#acode').addEventListener('input', e => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6); msg(''); clearTimeout(acT); if (e.target.value.length === 6) acT = setTimeout(ok, 150); });
      $('#af2').onsubmit = e => { e.preventDefault(); clearTimeout(acT); /* FERN-36: Enter right after the 6th digit sent the code twice */ const v = $('#acode').value; if (v.length !== 6) { msg('Der Code hat 6 Ziffern.', true, '#acode'); $('#acode').focus(); return; } ok(); };
      $('#aback').onclick = () => { authStep = authFrom; authRender(-1); };
      const rs = $('#aresend'); rs.onclick = async () => { if (!await sendCode(authTo.name, authTo.email, null, msg)) return; msg(t('codeOnWay'), false); rs.disabled = true; let n = 30; clearInterval(resendT); resendT = setInterval(() => { n--; rs.textContent = n > 0 ? t('resendIn', n) : t('resendB'); if (n <= 0) { clearInterval(resendT); rs.disabled = false; } }, 1000); };
    } else if (authStep === 'back') {
      $('#af3').onsubmit = async e => { e.preventDefault(); if (!await sendCode(S.known.name, S.known.email, $('#af3 button[type=submit]'), msg)) return; authTo = { ...S.known }; authFrom = 'mail'; authStep = 'code'; authRender(1); };
      $('#anot').onclick = () => { S.known = null; save(); authTo = null; authStep = INVITE ? 'start' : 'choice'; authRender(-1); };
    }
  }
  function authInit() { authStep = INVITE ? 'start' : S.known && !S.guest ? 'back' : 'choice'; authTo = null; authRender(0); }
  /* PER-19 'Als Gast umschauen': the landing steps aside, the map can be moved, a small bar leads back to sign-in */
  function setPeek(on) {
    peek = on; document.body.classList.toggle('peek', on);
    const lan = $('#landing'), pb = $('#peekBar'); clearTimeout(lan._t);
    $('#peekT').textContent = uiT('peekNote'); $('#peekIn').textContent = t('signInB');
    /* something is public: the trip page itself, with the account button as the way to sign in */
    if (on && (TRIP || PLAN)) { looking = true; pb.hidden = true; applyAccess(); return; }
    if (!on && looking) { looking = false; started = false; stopReplay(); popLayer(); applyAccess(); }
    if (on) { lan.classList.add('leave'); lan._t = setTimeout(() => { lan.hidden = true; lan.classList.remove('leave'); if (LIVEPUB) teaser(); /* the dot to the middle of the free map */ }, reduced() ? 0 : 400); pb.hidden = false; $('#peekIn').focus({ preventScroll: true }); }
    else { pb.hidden = true; lan.classList.remove('leave'); lan.hidden = false; }
  }
  const toSignIn = () => { setPeek(false); authStep = 'mail'; authRender(0); setTimeout(() => $('#amail') && $('#amail').focus({ preventScroll: true }), 50); };
  $('#peekIn').onclick = toSignIn;
  /* a quiet teaser: the country, one soft halo, no exact position */
  function teaser() {
    const e = LIVET && LIVET.entries.filter(x => x.ll).slice(-1)[0];
    clearOverlays(); mapMode = 'trip';
    if (LIVEPUB) { liveDot(LIVEPUB); return; }
    if (!e) { map.setVisited([], [], 'soft'); map.invalidateSize({ pan: false }); map.setView([25, 10], 1.5, { animate: false }); return; }
    const ll = e.ll;
    /* what strangers see coloured: current trip country only; no fill plus a label */
    const cur = tripCC(LIVET);
    map.setVisited(cur, cur, 'soft');
    /* what marks the travellers: the last 3 days of the real route ending in a dot */
    const at = ll;
    map.invalidateSize({ pan: false });focusLL(at, +4.5, { instant: true });
    haloLayer = L.layerGroup().addTo(map);
    {
      const pts = LIVET.entries.filter(x => x.ll).slice(-4).map(x => x.ll);
      if (pts.length > 1) L.polyline(pts, { color: AC(), weight: 3, opacity: 1, lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(haloLayer);
      L.marker(ll, { interactive: false, icon: L.divIcon({ className: 'tmw', html: '<span class="tm-pulse"></span><span class="tm-dot big"></span>', iconSize: [10, 10], iconAnchor: [5, 5] }) }).addTo(haloLayer);
    }L.marker(ll, { interactive: false, icon: L.divIcon({ className: 'tlabw', html: `<span class="tlab">${esc(LIVET.to < TODAY ? t('lastInC', cName(cur[0])) : t('nowIn', cName(cur[0])))}</span>`, iconSize: [0, 0], iconAnchor: [-16, -10] }) }).addTo(haloLayer);
  }
  /* PER-20: the public place, a little zoomed in: a blinking red dot and one line 'Gerade bei Budapest · vor 7 Std.' */
  function liveDot(lp) {
    const ll = [lp.lat, lp.lon], h = Math.max(1, Math.round((Date.now() - lp.t * 1000) / 3600000));
    map.setVisited(lp.cc ? [lp.cc] : [], lp.cc ? [lp.cc] : [], 'soft');
    map.invalidateSize({ pan: false }); focusLL(ll, lp.precision === 'exact' ? 7 : 6, { instant: true });
    haloLayer = L.layerGroup().addTo(map);
    L.marker(ll, { interactive: false, icon: L.divIcon({ className: 'tmw livepub', html: '<span class="tm-pulse"></span><span class="tm-pulse p2"></span><span class="tm-dot big"></span>', iconSize: [14, 14], iconAnchor: [7, 7] }) }).addTo(haloLayer);
    const where = lp.place ? uiT(h > 72 ? 'liveLast' : 'liveNear', lp.place) : uiT('liveHere'); /* older than 3 days: not 'right now' */
    L.marker(ll, { interactive: false, icon: L.divIcon({ className: 'tlabw', html: `<span class="tlab lplab">${esc(where)}<span class="tlago"> · ${esc(h < 48 ? t('ago').h(h) : t('ago').d(Math.round(h / 24)))}</span></span>`, iconSize: [0, 0], iconAnchor: [0, 0] }) }).addTo(haloLayer);
  }
  function startView() {
    const run = INDEX.trips.find(tr => tr.from && tr.from <= TODAY && (tr.to || TODAY) >= TODAY);
    if (run) return run.id;
    if (PLAN) return 'plan';
    return LIVE;
  }
  /* r7.1 (owner B): "our time right now where we are". A calm clock on the map: their local time, the place and how
     far ahead or behind the reader is. Offset from the weather service for the latest position (timezone=auto),
     else a rough estimate from the longitude. Updates every 20 s. Only for signed-in readers. */
  let otOff = null, otKey = '', otPlace = '', otT = 0;
  async function ourTime() {
    const el = $('#ourtime'); if (!el) return;
    /* FERN-37: the same position as the 'Zuletzt in' line (the phone's, when it is newer than the last day) */
    const e = phoneNow() || (LIVET && LIVET.entries.filter(x => x.ll).slice(-1)[0]);
    if (!e || stranger() || looking || !started) { el.hidden = true; return; }
    otPlace = town(e);
    const key = e.ll.join(',');
    /* FERN-38: the server's forecast is for the same place rule (phone position, else the last placed day) */
    if (otOff === null || otKey !== key) { otKey = key; otOff = Math.round(e.ll[1] / 15) * 3600; const d = await fetchWx(); if (d && d.utc_offset_seconds != null && otKey === key) otOff = d.utc_offset_seconds; }
    const now = Date.now(), their = new Date(now + otOff * 1000), hh = their.getUTCHours(), mm = their.getUTCMinutes();
    const mine = -new Date().getTimezoneOffset() * 60, diffH = Math.round((otOff - mine) / 360) / 10;
    const day = hh >= 6 && hh < 20, dtxt = diffH === 0 ? t('sameTime') : t('tzDiff', S.lang === 'en' ? String(Math.abs(diffH)) : Math.abs(diffH).toString().replace('.', ','), diffH > 0);
    const wd = their.toLocaleDateString(loc(), { weekday: 'short', timeZone: 'UTC' }).replace('.', '');
    /* r7.2 (owner: "uses too much space"): one small line, e.g. [sun] 16:52 Bangkok +6 h */
    const dShort = diffH === 0 ? '' : `${diffH > 0 ? '+' : '−'}${Math.abs(diffH).toString().replace('.', ',')} h`;
    el.innerHTML = `${I(day ? 'sun' : 'moon', 14, 2)}<b class="ot-t">${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}</b><span class="ot-s">${esc(otPlace)}</span>${dShort ? `<span class="ot-d">${dShort}</span>` : ''}`;
    el.title = t('ourTitle', wd, dtxt);
    el.setAttribute('aria-label', t('ourAria', otPlace, `${hh}:${String(mm).padStart(2, '0')}`, dtxt));
    const first = el.hidden; el.hidden = false; if (first && mapMode === 'trip') homePillUpdate(); clearTimeout(otT); otT = setTimeout(ourTime, 20000);
  }
  function shareNote(txt) {
    let el = $('#snote'); if (!el) { el = document.createElement('div'); el.id = 'snote'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
    el.textContent = txt; el.classList.add('show'); clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('show'), 1800);
  }
  /* PER-17: the head script hid everything until now (html.boot); one frame later the panel is in place */
  const bootDone = () => requestAnimationFrame(() => document.documentElement.classList.remove('boot'));
  async function applyAccess() {
    const st = stranger(), lan = $('#landing'), was = document.body.classList.contains('stranger');
    ['#panel', '#ctl', '#ourtime'].forEach(q2 => { const el = document.querySelector(q2); if (el) el.inert = st; });
    mapEl.setAttribute('role', 'region'); mapEl.setAttribute('aria-roledescription', t('mapRole')); mapEl.setAttribute('aria-label', t('mapOf', st || !TRIP ? '' : plain(TRIP.title)));
    document.body.classList.toggle('stranger', st);
    document.body.classList.toggle('looking', looking);
    clearTimeout(lan._t);
    if (!st && peek && !looking) { peek = false; document.body.classList.remove('peek'); $('#peekBar').hidden = true; }
    if (st && !peek) { lan.classList.remove('leave'); lan.hidden = false; }
    else if (!lan.hidden) { lan.classList.add('leave'); lan._t = setTimeout(() => { lan.hidden = true; lan.classList.remove('leave'); }, reduced() ? 0 : 400); }
    ownerBar();
    if (st) { started = false; stopReplay(); if (!peek) authInit(); teaser(); /* PER-74: frame the dot once the panel has its buttons and its real height */ ourTime(); bootDone(); return; }
    /* FERN-36: a reader with nothing to show (no trip yet, or the browser did not send the session) gets a line on the
       landing instead of a page that stops at an error */
    if (!TRIP && !PLAN) {
      clearTimeout(lan._t); lan.classList.remove('leave'); lan.hidden = false; document.body.classList.add('stranger');
      const a = $('#auth'); if (a) a.innerHTML = `<p class="muted" role="status">${esc(uiT('noTrip', myName()))}</p>`;
      bootDone(); return;
    }
    if (!started) {
      started = true; if (haloLayer) { haloLayer.remove(); haloLayer = null; }
      setSnap('mid', { refocus: false });
      if (!TRIP) { mapMode = 'plan'; tab = 'plan'; } /* only the 2027 plan is public (no trip for this visitor): it is the page */
      document.body.classList.toggle('planonly', !TRIP);
      renderHead(); renderTab(); buildTicks(); map.invalidateSize(); bootDone();
      justSignedIn = false;
      /* r7 (owner G): open what matters now: a running trip, else the planned trip, else the newest one.
         PER-21: new days on the live trip since this browser last saw it: replay from the last seen day to the newest
         (never from the start). Nothing new: back to the trip and day the reader looked at last. First visit: no replay. */
      const sv = startView(), E = LIVET ? LIVET.entries : [], seen = S.seenTo && LIVET ? S.seenTo[LIVET.id] : null;
      const fresh = seen ? E.findIndex(e => e.date > seen) : -1;
      const pos = S.pos && sv !== 'plan' && INDEX.trips.some(x => x.id === S.pos.trip) ? S.pos : null; /* PER-277: with a planned trip and no trip running, everyone opens on the plan, not on the old trip they looked at last */
      if (LIVET && E.length) { S.seenTo = { ...(S.seenTo || {}), [LIVET.id]: E[E.length - 1].date }; save(); }
      const dayOf = d => TRIP.entries.findIndex(e => e.date === d);
      if (fresh >= 0 && sv === LIVE) {
        await showTrip({ play: true, from: fresh - 1, fly: was, duration: 0.8 }); renderHead();
      } else if (pos && fresh < 0) {
        if (pos.trip !== TRIP.id) await openTrip(pos.trip); else { await showTrip({ fly: was, duration: 0.8 }); renderHead(); }
        const i = dayOf(pos.date); if (i >= 0 && i < TRIP.entries.length - 1) selectDay(i, true);
      }
      else if (sv === 'plan') { openPlan(); }
      else if (sv !== LIVE) { openTrip(sv); }
      else {
        await showTrip({ fly: was, duration: 0.8 });renderHead();
      }
      /* PER-24: once per browser, three steps for the first visit */
      if (!S.howto && !replaying) setTimeout(() => { if (S.howto || replaying || stranger() || !TRIP) return; S.howto = 1; save();
        openSheet(`<h2>${esc(uiT('howH'))}</h2><ol class="howto"><li>${esc(uiT(desktop() ? 'how1D' : 'how1'))}</li><li>${esc(uiT(desktop() ? 'how2D' : 'how2'))}</li><li>${esc(uiT('how3'))}</li></ol><div class="acts2"><button class="btn dark" id="howOk">${esc(uiT('howOk'))}</button></div>`);
        $('#howOk').onclick = popLayer; /* PER-59: focus goes to the heading like in every sheet (modalOn); focusing the button drew a ring nobody tabbed to, a double red ring */ }, 1500);
    } else refreshAll();
    ourTime();
  }

  /* i18n-owner-start: the sync panel is only for the trip owner on the laptop and stays German (test/i18n-static.js skips it) */
  /* ==================== LOCAL PREVIEW + SYNC: only in mini preview (api/preview answers there and nowhere else) ====================
     The bar shows what a sync would send (api/preview/changes), "Ansehen als" switches the preview server between guest
     and stranger (api/preview/as), the sheet starts the sync (api/preview/sync) and follows its progress. */
  let PVC = null; /* the last answer of api/preview/changes: {plan: {upload, delete, counts, files, bytes}, text} or {error} */
  const sizeTxt = b => { const mb = b / 1048576; return (b < 1048576 ? Math.max(b ? 1 : 0, Math.ceil(b / 1024)) + ' KB' : mb < 10 ? mb.toFixed(1) + ' MB' : Math.round(mb) + ' MB').replace('.', S.lang === 'en' ? '.' : ','); };
  const filesTxt = n => S.lang === 'en' ? `${n} ${n === 1 ? 'file' : 'files'}` : `${n} ${n === 1 ? 'Datei' : 'Dateien'}`;
  const pendingN = () => PVC && PVC.plan ? (PVC.plan.files || 0) + (PVC.plan.delete || []).length : 0;
  async function loadChanges() {
    if (!S.local) return;
    try { PVC = await Api.changes(S.lang); }
    catch (e) { PVC = { error: e.status === 409 ? 'Noch nicht angemeldet: zuerst mini login.' : 'Änderungen konnten nicht gelesen werden.' }; }
    S.synced = !PVC.error && !pendingN(); ownerBar();
  }
  function ownerBar() {
    const on = S.local;document.body.classList.toggle('local', on);$('#owner').hidden = !on;
    if (!on) return;
    const sb = $('#syncBtn'), n = pendingN();
    $('#ownerText').textContent = PVC && PVC.error ? 'Vorschau · ' + PVC.error : S.synced || !PVC ? 'Vorschau · alles synchronisiert' : `Vorschau · ${(PVC.text && PVC.text[0]) || filesTxt(n)}`;
    $('#asSeg [data-as=guest]').textContent = 'Gast';$('#asSeg [data-as=stranger]').textContent = 'Fremd';{
      sb.style.opacity = ''; sb.hidden = false;
      const lab = (S.synced ? I('check', 16, 2) + 'Synchron' : I('upload', 16, 2) + `Hochladen (${n})`);
      sb.innerHTML = lab; sb.setAttribute('aria-label', 'Synchronisieren'); sb.title = 'Synchronisieren';
    }
    $$('#asSeg button').forEach(b => b.classList.toggle('on', b.dataset.as === S.as));
  }
  /* "Ansehen als": the preview server decides what the page gets, so the data is loaded again */
  async function viewAs(as) {
    if (as === S.as) return; S.as = as; save(); ownerBar();
    try { await Api.previewAs(as); } catch (e) { /* keep the local choice */ }
    stopReplay(); await loadData(); started = false; applyAccess();
  }
  $$('#asSeg button').forEach(b => b.onclick = () => viewAs(b.dataset.as));
  let syncPoll = 0, syncAto = 0;
  function toast(txt) {
    let el = $('#toast'); if (!el) { el = document.createElement('div'); el.id = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
    el.innerHTML = `${I('check', 16, 2)}<span>${esc(txt)}</span>`; void el.offsetWidth; el.classList.add('open'); clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove('open'), 3000);
  }
  /* the sync sheet in its three states: 'review', 'progress' (pr = the server's progress) and 'done' (res = its report) */
  function syncSet(st, pr = {}, res = null) {
    const sh = $('#sheet'); if (!sh || !sh.classList.contains('sync')) return;
    const sgo = $('#sgo');
    if (st === 'progress') {
      sh.dataset.st = 'progress'; sh.dataset.busy = '1';
      const ft = pr.filesTotal || pendingN() || 1, fd2 = Math.min(pr.filesDone || 0, ft), bt = pr.bytesTotal || 0, bd = Math.min(pr.bytesDone || 0, bt);
      const pp = bt ? Math.round(bd / bt * 100) : Math.round(fd2 / ft * 100);
      { const r = $('#sprow'); r.hidden = false; r.innerHTML = `<div class="pbar"><i style="width:${pp}%"></i></div><div class="ptxt">${fd2} von ${ft}${bt ? ` · ${sizeTxt(bd)} von ${sizeTxt(bt)}` : ''}</div><button class="btn ghost" id="sbg">Im Hintergrund weiter</button>`; $('#sbg').onclick = popLayer; }
      return;
    }
    if (st === 'done') {
      delete sh.dataset.busy; if ($('#sprow')) $('#sprow').hidden = true;
      const ok = res && res.ok !== false && !res.interrupted;
      if (ok) { S.synced = true; save(); $$('.new').forEach(x => x.remove()); }
      sh.dataset.st = 'done';
      const words = res && res.text && res.text.length ? res.text.join(' ') : '';
      sh.innerHTML = ok
        ? `<div class="ok"><span class="okc">${I('check', 24, 2)}</span><h2>Alles hochgeladen</h2><p class="muted">${esc(words)}</p><div class="acts2"><button class="btn dark" id="sfin">Fertig</button></div></div>`
        : `<div class="ok"><h2>Synchronisieren hat nicht geklappt</h2><p class="muted">${esc((res && res.error) || words || 'Bitte im Terminal nachsehen.')}</p><div class="acts2"><button class="btn dark" id="sfin">Schliessen</button></div></div>`;
      if (!reduced()) sh.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
      $('#sfin').onclick = popLayer; clearTimeout(syncAto);
      if (ok) syncAto = setTimeout(() => { const s2 = $('#sheet'); if (s2 && s2.classList.contains('open') && $('.ok', s2)) popLayer(); }, 3000);
      loadChanges();
      void sgo;
    }
  }
  /* follow a running sync until it reports */
  function followSync() {
    clearTimeout(syncPoll);
    const tick = async () => {
      let j = null; try { j = await Api.syncState(); } catch (e) { /* try again */ }
      if (j && !j.running && j.result) { syncSet('done', {}, j.result); ownerBar(); return; }
      if (j && j.progress) syncSet('progress', j.progress);
      syncPoll = setTimeout(tick, 400);
    };
    tick();
  }
  /* what the sheet lists: new and changed days with their titles, photos with a few thumbnails, settings, every file */
  function syncList() {
    const p = PVC.plan, c = p.counts || {}, up = p.upload || [], del = p.delete || [];
    const ent = up.filter(f => /^trips\/[^/]+\/entries\/[^/]+\.json$/.test(f.path));
    const pics = up.filter(f => /^trips\/[^/]+\/media\/.+\.(jpe?g|png|webp)$/i.test(f.path));
    const dayRow = f => { const [, tr, id] = f.path.match(/^trips\/([^/]+)\/entries\/(.+)\.json$/); const e = TRIP && TRIP.id === tr && TRIP.entries.find(x => x.id === id); return `<div>${e ? title(e) : esc(id)}<span class="muted"> · ${e ? esc(fd(e.date)) : esc(tr)}${f.new ? '' : ' · geändert'}</span></div>`; };
    const thumb = f => `media/${f.path.replace(/^trips\/([^/]+)\/media\//, '$1/')}?w=640`;
    const filesLi = up.map(f => `<li><span>${esc(f.path)}</span><span>${f.new ? 'neu' : 'geändert'}</span></li>`).join('') + del.map(f => `<li><span>${esc(f.path || f)}</span><span>gelöscht</span></li>`).join('');
    const nDays = (c.daysNew || 0) + (c.daysChanged || 0), nPics = (c.photos || 0) + (c.videos || 0);
    return `<ul class="sum">${nDays ? `<li><b>${c.daysNew ? t('daysNew', c.daysNew) : ''}${c.daysNew && c.daysChanged ? ', ' : ''}${c.daysChanged ? t('daysChg', c.daysChanged) : ''}</b><div class="sl">${ent.slice(0, 6).map(dayRow).join('')}</div></li>` : ''}
        ${nPics ? `<li><b>${nPics} ${nPics === 1 ? 'Foto' : 'Fotos'}</b><div class="thumbs">${pics.slice(0, 4).map(f => `<img src="${esc(thumb(f))}" alt="" width="48" height="48">`).join('')}${nPics > 4 ? `<span class="more">+${nPics - 4}</span>` : ''}</div></li>` : ''}
        ${c.settings ? '<li><b>Einstellungen geändert</b></li>' : ''}${c.guests ? '<li><b>Gästeliste geändert</b></li>' : ''}${del.length ? `<li><b>${del.length} gelöscht</b></li>` : ''}
        <li class="det"><button id="sdet" aria-expanded="false"><span>Details · ${esc(filesTxt(p.files || up.length))}</span>${I('chevron-down', 16)}</button><div class="detp"><div class="deti"><ul class="files mono">${filesLi}</ul></div></div></li></ul>`;
  }
  $('#syncBtn').onclick = async () => {
    clearTimeout(syncPoll); clearTimeout(syncAto);
    await loadChanges();
    if (PV && PV.syncing) { PV.syncing = false; }
    const p = PVC && PVC.plan, empty = !p || !pendingN();
    const list = PVC && PVC.error ? `<p class="muted">${esc(PVC.error)}</p>` : empty ? '<p class="muted">Nichts zu senden, alles ist auf dem Server.</p>' : syncList();
    /* f03: one height in all three states: fixed header and footer, scrolling file list, a reserved 64 px status region */
    openSheet(`<div class="shead"><h2>Synchronisieren</h2><div class="muted">${p ? `${esc(filesTxt(p.files || 0))}, ${esc(sizeTxt(p.bytes || 0))}` : ''}</div></div>
      <div class="sbody">${list}</div>
      <div class="sstat"><div class="prog" hidden><i></i></div><div id="sdone" class="muted" hidden></div></div>
      <div class="acts2 sfoot"><button class="btn dark" id="sgo"${PVC && PVC.error ? ' disabled' : ''}>${empty ? 'Nochmals hochladen' : 'Hochladen'}</button><button class="btn line" id="sx">Schliessen</button><div id="sprow" hidden></div></div>`, () => { clearTimeout(syncPoll); clearTimeout(syncAto); }, 'sync');
    const det = $('#sdet');if (det) det.onclick = () => { const o = det.parentNode.classList.toggle('open'); det.setAttribute('aria-expanded', o); };
    $('#sx').onclick = popLayer; /* a running sync goes on in the background; the bar shows when it is done */
    $('#sgo').onclick = async () => {
      const big = p && (p.delete || []).length > 10;
      if (big && !confirm(`${p.delete.length} Dateien werden auf dem Server gelöscht. Trotzdem synchronisieren?`)) return;
      $('#sgo').disabled = true; syncSet('progress', { filesDone: 0, filesTotal: pendingN() });
      try { await Api.sync(S.lang, big); } catch (e) { if (e.status !== 409) { syncSet('done', {}, { ok: false, error: e.message }); return; } }
      followSync();
    };
    if (PV && PV.syncing) followSync();
  };
  /* after a sync started elsewhere (mini sync in the terminal) the bar catches up when the page gets focus again */
  addEventListener('focus', () => { if (S.local) loadChanges(); });

  function refreshAll() {
    applyStatic(); ownerBar(); if (started) { renderHead(); if (tab === 'days') renderDays(true); else renderTab(); }
    map.invalidateSize();
  }
  let rz = 0;addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { map.invalidateSize({ pan: !stranger() }); if (!stranger()) setSnap(snap, { refocus: false }); }, 100); });/* f05: no re-centring while the landing shows (keyboard, error line) */

  /* ---------- boot ---------- */
  /* i18n-owner-end */
  /* who is looking: mini preview (api/preview, only on the laptop), a sign-in link (?signin=), or the session cookie */
  let linkMsg = '';
  async function whoAmI() {
    const pv = await Api.previewState().catch(() => null);
    if (pv && pv.local) { S.local = true; S.as = pv.as === 'stranger' ? 'stranger' : 'guest'; S.synced = !!(pv.lastSync && pv.lastSync.finished && !pv.syncing); PV = pv; }
    const tok = q.get('signin');
    if (tok) {
      history.replaceState(null, '', location.pathname);
      if (!S.local) {
        try { signedIn(await Api.link(tok)); } catch (e) { linkMsg = e.status === 429 ? uiT('tooMany') : uiT('linkOld'); }
      }
    }
    if (!S.guest) {
      try {
        const me = await Api.me();
        if (me.allow) inv = me.allow !== 'anyone';
        if (me.signedIn) S.guest = { name: me.name, email: me.email, until: S.until || 0 };
        else if (me.expired) S.known = { name: me.name, email: me.email };
      } catch (e) { /* offline: show what the browser has */ }
    }
    save();
  }
  /* a successful verify / link answer: {token, name, email, expires} */
  function signedIn(r) {
    Api.setSession(r.token);
    S.guest = { name: r.name, email: r.email, until: (r.expires || 0) * 1000 }; S.until = S.guest.until;
    S.known = { name: r.name, email: r.email }; S.hint = true; justSignedIn = true; save();
    if (q.has('invite')) try { history.replaceState(history.state, '', location.pathname); } catch (e) {} /* FERN-36: the used invite code leaves the address bar */
  }
  /* the trip list, the plan and the trip that opens first; called again after sign-in (more trips become visible) */
  async function loadData() {
    Api.forget(); forgetWx();
    INDEX = await Api.index(justSignedIn); /* the preloaded list was fetched as a stranger */
    const plan = INDEX.plan ? await Api.plan().catch(() => null) : null; /* the trip list says when there is a plan */
    PLAN = plan ? (Array.isArray(plan) ? plan : plan.stops || null) : null; if (PLAN && !PLAN.length) PLAN = null;
    OPTS = (plan && plan.options) || []; PLANFILM = (plan && plan.film) || null;
    const rs = INDEX.trips.filter(tr => tr.route && tr.route.length > 1);
    ROUTES = Object.fromEntries(rs.map(tr => [tr.id, tr.route])); /* {} when the server sends no route lines */
    LIVE = pickLive();
    TRIP = LIVE ? asLive(await Mini.trip(LIVE)) : null; LIVET = TRIP;
    curIdx = TRIP ? TRIP.entries.length - 1 : 0; tab = 'days';
    const now = S.guest || S.local ? await Api.now().catch(() => null) : null; if (now && now.delayHours) DELAY_H = now.delayHours;
    NOWPOS = now && now.enabled && now.lat != null ? [now.lat, now.lon] : null; /* delayed and coarse (api/now) */
    NOWT = NOWPOS && now.t ? now.t * 1000 : 0;
    /* PER-20: a visitor sees where we are as a blinking dot, at the nearest big city unless the owner says exact */
    const lp = !S.guest && !S.local ? await Api.live().catch(() => null) : null;
    LIVEPUB = lp && lp.enabled && lp.lat != null ? lp : null;
  }
  /* the running trip, else the newest one that has started */
  function pickLive() {
    const trips = INDEX.trips.filter(tr => tr.from && tr.from <= TODAY);
    const run = trips.find(tr => (tr.to || TODAY) >= TODAY);
    if (run) return run.id;
    const nw = trips.slice().sort((a, b) => b.from.localeCompare(a.from))[0];
    return nw ? nw.id : (INDEX.trips[0] && INDEX.trips[0].id) || null;
  }
  await whoAmI();
  await loadData();
  loadChanges();
  applyStatic(); ownerBar(); setSnap('mid', { refocus: false });
  /* f02: the preview bar has the height of its content; --bar and the Synchronisieren button follow it */
  { const ob = $('#owner'); const up = () => { if (ob.hidden) { document.body.style.removeProperty('--bar'); return; } document.body.style.setProperty('--bar', ob.offsetHeight + 'px'); map.invalidateSize({ pan: false }); };
    if (window.ResizeObserver) new ResizeObserver(up).observe(ob); }
  addEventListener('resize', placeTabInd);
  if (!stranger() && TRIP) { renderHead(); renderDays(); buildTicks(); }
  else buildTicks();
  await applyAccess(); bootDone();
  dataInit();
  if (linkMsg) authMsg(linkMsg);
})();
