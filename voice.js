// Czech voice recognition & command parser for Rodinná kasička
// Handles Czech STT quirks:
// - Auto-punctuation turns spoken "čárka" into a literal comma (",")!
// - Czech declensions (Vilém -> Viléma/Vilémovi/Viléme, Pavel -> Pavlovi, Eliška -> Elišce)
// - Mobile Safari/Chrome ending recognition without setting isFinal = true

const TRIGGER_WORDS = new Set([
  'carka', 'carku', 'carky', 'carek', 'carkou', 'carkami',
  'slovo', 'slova', 'slov', 'sproste', 'sprosty', 'sprostak',
  'nadavka', 'nadavku', 'nadavky', 'nadaval', 'nadavala',
  'zapis', 'zapsat', 'pis', 'napis', 'pridat', 'pridej', 'pripis', 'dej',
  'petka', 'petku', 'plus', 'kasicka', 'kasicky', 'pokuta', 'pokutu',
]);

const UNDO_WORDS = new Set(['zpet', 'vratit', 'vrat', 'zrusit', 'zrus', 'omyl', 'smazat']);

const STOP_WORDS = new Set([
  'pro', 'na', 'za', 'od', 'do', 'u', 'si', 'se', 'je', 'a', 'i', 'ma', 'dostal', 'dostala', 'rekl', 'rekla',
]);

const NUMBER_WORDS = new Map([
  ['jedna', 1], ['jednu', 1], ['jeden', 1], ['jedno', 1], ['jednou', 1],
  ['dva', 2], ['dve', 2], ['dvema', 2], ['dvakrat', 2],
  ['tri', 3], ['trikrat', 3],
  ['ctyri', 4], ['ctyrikrat', 4],
  ['pet', 5], ['petkrat', 5],
  ['sest', 6], ['sedm', 7], ['osm', 8], ['devet', 9], ['deset', 10],
]);

const CURRENCY_WORDS = new Set(['kc', 'korun', 'koruny', 'korunu', 'koruna']);

export function normalizeCzech(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array(b.length + 1);
  const curr = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

function buildCzechStems(normName) {
  const stems = new Set([normName]);
  // Drop trailing vowel (Táta -> tat, Máma -> mam, Kuba -> kub, Eliška -> elisk)
  if (normName.length >= 4 && /[aeoikuy]$/.test(normName)) {
    const base = normName.slice(0, -1);
    stems.add(base);
    if (base.endsWith('k')) stems.add(`${base.slice(0, -1)}c`); // Eliška -> Elišce
    if (base.endsWith('h')) stems.add(`${base.slice(0, -1)}z`);
    if (base.endsWith('ch')) stems.add(`${base.slice(0, -2)}s`);
  }
  // Czech fleeting 'e' before final consonant (Pavel -> pavl, Marek -> mark, Karel -> karl)
  if (normName.length >= 4 && /[bcdfghjklmnpqrstvwxz]e[bcdfghjklmnpqrstvwxz]$/.test(normName)) {
    stems.add(normName.slice(0, -2) + normName.slice(-1));
  }
  return Array.from(stems).filter((s) => s.length >= 3);
}

function isReservedWord(tok) {
  return TRIGGER_WORDS.has(tok) || NUMBER_WORDS.has(tok) || CURRENCY_WORDS.has(tok) || STOP_WORDS.has(tok) || UNDO_WORDS.has(tok);
}

function scoreMemberMatch(tokens, member) {
  const normName = normalizeCzech(member.name);
  if (!normName) return 0;
  const primary = normName.split(' ')[0];
  const stems = buildCzechStems(primary);

  let best = 0;
  for (const tok of tokens) {
    if (!tok || isReservedWord(tok)) continue;

    if (tok === primary || tok === normName) {
      best = Math.max(best, 100);
      continue;
    }

    for (const stem of stems) {
      if (tok.startsWith(stem)) {
        const extra = tok.length - stem.length;
        if (extra >= 0 && extra <= 5) {
          best = Math.max(best, 93 - extra);
        }
      }
    }

    if (primary.length >= 3 && Math.abs(tok.length - primary.length) <= 2) {
      const dist = levenshtein(tok, primary);
      const maxDist = primary.length >= 5 ? 2 : 1;
      if (dist <= maxDist) {
        best = Math.max(best, 82 - dist * 10);
      }
    }
  }
  return best;
}

function extractCount(tokens, rawText) {
  // Multiple consecutive commas from Czech STT auto-punctuation (", ,")
  const commaCount = (String(rawText || '').match(/,/g) || []).length;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const next = tokens[i + 1] || '';

    // Do not treat "5 Kč" / "pět korun" as 5 marks
    if ((tok === '5' || tok === 'pet') && CURRENCY_WORDS.has(next)) {
      continue;
    }

    if (/^\d+$/.test(tok)) {
      const n = parseInt(tok, 10);
      if (n >= 1 && n <= 20) return n;
    }
    if (NUMBER_WORDS.has(tok)) {
      return NUMBER_WORDS.get(tok);
    }
  }

  if (commaCount >= 2 && commaCount <= 5) return commaCount;
  return 1;
}

function hasTrigger(tokens, rawText) {
  // CRITICAL: Czech STT often converts spoken "čárka" directly into a comma character ","!
  if (String(rawText || '').includes(',')) return true;

  return tokens.some((tok) => {
    if (TRIGGER_WORDS.has(tok)) return true;
    if (tok.length >= 4 && tok.length <= 7 && levenshtein(tok, 'carka') <= 1) return true;
    if (tok.length >= 4 && tok.length <= 7 && levenshtein(tok, 'carku') <= 1) return true;
    return false;
  });
}

function extractCandidateName(rawText) {
  const words = String(rawText || '')
    .replace(/[.,!?;:„“"()]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  for (const w of words) {
    const norm = normalizeCzech(w);
    if (!norm || norm.length < 2 || /^\d+$/.test(norm) || isReservedWord(norm)) continue;
    return w.charAt(0).toUpperCase() + w.slice(1);
  }
  return '';
}

/**
 * Parse Czech speech alternatives into an action:
 * - { type: 'add', member, count, transcript, hasExplicitTrigger }
 * - { type: 'undo', transcript }
 * - { type: 'unknown-member', suggestedName, count, transcript }
 * - null
 */
export function parseCzechVoiceCommand(alternatives, members) {
  if (!Array.isArray(alternatives) || alternatives.length === 0) return null;
  const list = Array.isArray(members) ? members : [];

  let bestAdd = null;
  let fallbackUnknown = null;

  for (let altIdx = 0; altIdx < alternatives.length; altIdx++) {
    const raw = String(alternatives[altIdx] || '').trim();
    const norm = normalizeCzech(raw);
    if (!norm) continue;
    const tokens = norm.split(' ');

    // Check voice Undo ("zpět", "vrátit", "omyl")
    if (tokens.length <= 2 && tokens.some((t) => UNDO_WORDS.has(t))) {
      return { type: 'undo', transcript: raw };
    }

    const triggered = hasTrigger(tokens, raw);
    const count = extractCount(tokens, raw);

    // Match against known family members
    const scored = list
      .map((member) => ({ member, score: scoreMemberMatch(tokens, member) }))
      .filter((x) => x.score >= 62)
      .sort((a, b) => b.score - a.score);

    if (scored.length > 0) {
      const unambiguous = scored.length === 1 || (scored[0].score - scored[1].score >= 5);
      // Accept with trigger word/comma, OR short direct utterance (1-3 words, strong match)
      const okWithoutTrigger = !triggered && tokens.length <= 3 && scored[0].score >= 80;
      if (unambiguous && (triggered || okWithoutTrigger)) {
        const totalScore = scored[0].score + (triggered ? 25 : 0) - altIdx * 2;
        if (!bestAdd || totalScore > bestAdd.totalScore) {
          bestAdd = {
            type: 'add',
            member: scored[0].member,
            count,
            transcript: raw,
            hasExplicitTrigger: triggered,
            totalScore,
          };
        }
      }
    } else if (triggered && !fallbackUnknown) {
      // User clearly said "<Name> čárka" (or "<Name>,"), but that person isn't in the member list yet!
      const suggestedName = extractCandidateName(raw);
      if (suggestedName) {
        fallbackUnknown = {
          type: 'unknown-member',
          suggestedName,
          count,
          transcript: raw,
        };
      }
    }
  }

  if (bestAdd) {
    return {
      type: 'add',
      member: bestAdd.member,
      count: bestAdd.count,
      transcript: bestAdd.transcript,
      hasExplicitTrigger: bestAdd.hasExplicitTrigger,
    };
  }
  return fallbackUnknown;
}

export function isSpeechSupported() {
  return typeof window !== 'undefined' && Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

// Shared AudioContext unlocked on user gesture so iOS Safari plays chime reliably
let sharedAudioCtx = null;

export function unlockAudio() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      sharedAudioCtx.resume().catch(() => {});
    }
  } catch {
    // ignore
  }
}

export function playConfirmFeedback() {
  try {
    if (navigator.vibrate) navigator.vibrate(40);
  } catch {
    // ignore
  }
  try {
    if (!sharedAudioCtx) unlockAudio();
    if (!sharedAudioCtx) return;
    if (sharedAudioCtx.state === 'suspended') {
      sharedAudioCtx.resume().catch(() => {});
    }
    const now = sharedAudioCtx.currentTime;
    const osc = sharedAudioCtx.createOscillator();
    const gain = sharedAudioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.08);
    gain.gain.setValueAtTime(0.09, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(gain);
    gain.connect(sharedAudioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.17);
  } catch {
    // ignore
  }
}

export function createVoiceController({ getMembers, onCommand, onInterim, onNoMatch, onStateChange, onError }) {
  const RecognitionCtor = typeof window !== 'undefined'
    ? (window.SpeechRecognition || window.webkitSpeechRecognition)
    : null;

  let recognition = null;
  let listening = false;
  let settledForSession = false;
  let latestAlternatives = [];
  let settleTimer = null;

  function clearSettleTimer() {
    if (settleTimer) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
  }

  function finishWithAlternatives(alts) {
    if (settledForSession) return;
    const parsed = parseCzechVoiceCommand(alts, getMembers());
    if (parsed) {
      settledForSession = true;
      clearSettleTimer();
      stop();
      playConfirmFeedback();
      onCommand(parsed);
      return true;
    }
    return false;
  }

  function stop() {
    listening = false;
    clearSettleTimer();
    if (recognition) {
      const rec = recognition;
      recognition = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.stop();
      } catch {
        // ignore
      }
    }
    onStateChange('idle');
  }

  function start() {
    unlockAudio();
    if (!RecognitionCtor) {
      onError('Tento prohlížeč nepodporuje hlasové ovládání. Otevřete stránku v Chrome nebo Safari.');
      return false;
    }
    if (listening) {
      // If user taps Stop while we already heard a valid phrase, commit it!
      if (!settledForSession && latestAlternatives.length > 0) {
        if (finishWithAlternatives(latestAlternatives)) return false;
      }
      stop();
      return false;
    }

    listening = true;
    settledForSession = false;
    latestAlternatives = [];
    clearSettleTimer();

    const rec = new RecognitionCtor();
    rec.lang = 'cs-CZ';
    rec.interimResults = true;
    rec.maxAlternatives = 5;
    rec.continuous = false;
    recognition = rec;

    rec.onstart = () => {
      onStateChange('listening');
    };

    rec.onresult = (event) => {
      if (settledForSession) return;

      const collectedAlts = [];
      let anyFinal = false;

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) anyFinal = true;
        for (let a = 0; a < result.length; a++) {
          const t = String(result[a].transcript || '').trim();
          if (t && !collectedAlts.includes(t)) collectedAlts.push(t);
        }
      }

      if (collectedAlts.length === 0) return;
      latestAlternatives = collectedAlts;
      onInterim(collectedAlts[0]);

      if (anyFinal) {
        if (!finishWithAlternatives(collectedAlts)) {
          settledForSession = true;
          stop();
          onNoMatch(collectedAlts[0]);
        }
        return;
      }

      // Fast interim commit: if we already see a clear triggered command ("Vilém čárka" or "Vilém,"),
      // wait 550ms for any extra words ("dvě čárky"), then log immediately even if mobile STT delays isFinal!
      clearSettleTimer();
      const interimParsed = parseCzechVoiceCommand(collectedAlts, getMembers());
      if (interimParsed && (interimParsed.type === 'undo' || interimParsed.hasExplicitTrigger)) {
        settleTimer = setTimeout(() => {
          finishWithAlternatives(latestAlternatives);
        }, 550);
      }
    };

    rec.onerror = (event) => {
      const err = event && event.error ? event.error : 'unknown';
      if (err === 'aborted' || settledForSession) return;

      // Before showing error, check if we already captured a valid interim phrase
      if (latestAlternatives.length > 0 && finishWithAlternatives(latestAlternatives)) {
        return;
      }

      settledForSession = true;
      stop();

      if (err === 'no-speech') {
        onError('Nic jsem neslyšel. Klepněte znovu a řekněte nahlas třeba „Vilém čárka“.');
      } else if (err === 'not-allowed' || err === 'service-not-allowed') {
        onError('Prohlížeč nemá povolený mikrofon. Povolte mikrofon u ikony zámku v adresním řádku.');
      } else if (err === 'audio-capture') {
        onError('Nepodařilo se najít mikrofon na tomto zařízení.');
      } else if (err === 'network') {
        onError('Hlasové rozpoznávání potřebuje připojení k internetu.');
      } else {
        onError('Hlasové rozpoznávání se přerušilo. Zkuste to ještě jednou.');
      }
    };

    rec.onend = () => {
      if (settledForSession) return;
      // CRITICAL mobile Safari/Chrome fallback: commit latest interim transcript if STT ended without isFinal!
      if (latestAlternatives.length > 0) {
        if (finishWithAlternatives(latestAlternatives)) return;
        settledForSession = true;
        stop();
        onNoMatch(latestAlternatives[0]);
        return;
      }
      stop();
    };

    try {
      rec.start();
      onStateChange('listening');
      return true;
    } catch {
      stop();
      onError('Mikrofon se nepodařilo spustit. Zkuste klepnout ještě jednou.');
      return false;
    }
  }

  return {
    start,
    stop,
    isListening: () => listening,
  };
}
