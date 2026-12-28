// Czech voice recognition & command parser for Rodinná kasička
// Supports natural Czech commands like "Vilém čárka", "Vilémovi čárku", "Vilém dvě čárky"

const TRIGGER_WORDS = new Set([
  'carka', 'carku', 'carky', 'carek', 'carkou', 'carkami',
  'slovo', 'slova', 'slov', 'sproste', 'sprosty', 'sprostak',
  'nadavka', 'nadavku', 'nadavky', 'nadaval', 'nadavala',
  'zapis', 'zapsat', 'pis', 'napis', 'pridat', 'pridej', 'pripis',
  'petka', 'petku', 'plus', 'kasicka', 'kasicky', 'pokuta', 'pokutu',
]);

const NUMBER_WORDS = new Map([
  ['jedna', 1], ['jednu', 1], ['jeden', 1], ['jedno', 1],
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

function memberStem(normName) {
  if (normName.length >= 4 && /[aeoiku]$/.test(normName)) {
    return normName.slice(0, -1);
  }
  return normName;
}

function scoreMemberMatch(tokens, member) {
  const normName = normalizeCzech(member.name);
  if (!normName) return 0;
  const nameParts = normName.split(' ');
  const primary = nameParts[0];
  const stem = memberStem(primary);
  // Handle Czech k->c alternation (Eliška -> Elišce, Anička -> Aničce)
  const altStem = stem.endsWith('k') ? `${stem.slice(0, -1)}c` : '';

  let best = 0;
  for (const tok of tokens) {
    if (!tok || TRIGGER_WORDS.has(tok) || NUMBER_WORDS.has(tok) || CURRENCY_WORDS.has(tok)) {
      continue;
    }
    // 1. Exact full match
    if (tok === primary || tok === normName) {
      best = Math.max(best, 100);
      continue;
    }
    // 2. Czech declension prefix match (e.g., "vilemovi", "vilema", "tatovi", "kubovi", "elisce")
    if (stem.length >= 3 && (tok.startsWith(stem) || (altStem && tok.startsWith(altStem)))) {
      const extraLen = tok.length - stem.length;
      if (extraLen >= 0 && extraLen <= 4) {
        best = Math.max(best, 92 - extraLen);
        continue;
      }
    }
    // 3. Fuzzy edit distance for slight speech recognition errors (e.g., "filem" -> "vilem")
    if (primary.length >= 3 && Math.abs(tok.length - primary.length) <= 2) {
      const dist = levenshtein(tok, primary);
      const maxDist = primary.length >= 6 ? 2 : 1;
      if (dist <= maxDist) {
        best = Math.max(best, 80 - dist * 12);
      }
    }
  }
  return best;
}

function extractCount(tokens) {
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const next = tokens[i + 1] || '';

    // Avoid treating "5 Kč" / "pět korun" as 5 tally marks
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
  return 1;
}

function hasTriggerWord(tokens) {
  return tokens.some((tok) => {
    if (TRIGGER_WORDS.has(tok)) return true;
    // Fuzzy check for "carka" / "carku" / "carky"
    if (tok.length >= 4 && tok.length <= 7 && levenshtein(tok, 'carka') <= 1) return true;
    if (tok.length >= 4 && tok.length <= 7 && levenshtein(tok, 'carku') <= 1) return true;
    return false;
  });
}

/**
 * Parse one or more speech recognition alternatives into a tally command.
 * @param {string[]} alternatives - Raw recognized strings (best first)
 * @param {Array<{id: string, name: string}>} members - Current family members
 * @param {{ requireTrigger?: boolean }} options
 * @returns {{ member: object, count: number, transcript: string } | null}
 */
export function parseCzechVoiceCommand(alternatives, members, { requireTrigger = false } = {}) {
  if (!Array.isArray(alternatives) || !Array.isArray(members) || members.length === 0) {
    return null;
  }

  let bestCandidate = null;

  for (let altIdx = 0; altIdx < alternatives.length; altIdx++) {
    const raw = String(alternatives[altIdx] || '').trim();
    const norm = normalizeCzech(raw);
    if (!norm) continue;
    const tokens = norm.split(' ');
    const triggered = hasTriggerWord(tokens);

    if (requireTrigger && !triggered) continue;

    // Score every family member
    const scored = members
      .map((member) => ({ member, score: scoreMemberMatch(tokens, member) }))
      .filter((x) => x.score >= 68)
      .sort((a, b) => b.score - a.score);

    if (scored.length === 0) continue;

    // Reject ambiguous tie between two different members
    if (scored.length >= 2 && scored[0].score - scored[1].score < 6) continue;

    // In single-command mode without a trigger word, allow short utterances (1–2 words) with strong match
    if (!triggered && (tokens.length > 2 || scored[0].score < 85)) continue;

    const totalScore = scored[0].score + (triggered ? 20 : 0) - altIdx * 2;
    if (!bestCandidate || totalScore > bestCandidate.totalScore) {
      bestCandidate = {
        member: scored[0].member,
        count: extractCount(tokens),
        transcript: raw,
        totalScore,
      };
    }
  }

  if (!bestCandidate) return null;
  return {
    member: bestCandidate.member,
    count: bestCandidate.count,
    transcript: bestCandidate.transcript,
  };
}

export function isSpeechSupported() {
  return typeof window !== 'undefined' && Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export function playConfirmChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, ctx.currentTime); // D5
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.09); // A5
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.16);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.17);
    setTimeout(() => ctx.close().catch(() => {}), 300);
  } catch {
    // Audio feedback is optional
  }
}

export function createVoiceController({ getMembers, onMatch, onInterim, onNoMatch, onStateChange, onError }) {
  const RecognitionCtor = typeof window !== 'undefined'
    ? (window.SpeechRecognition || window.webkitSpeechRecognition)
    : null;

  let recognition = null;
  let listening = false;
  let continuousMode = false;
  let restartTimer = null;
  let lastLoggedSignature = '';
  let lastLoggedAt = 0;

  function setContinuous(enabled) {
    continuousMode = Boolean(enabled);
  }

  function stop() {
    listening = false;
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    if (recognition) {
      try {
        recognition.onend = null;
        recognition.stop();
      } catch {
        // ignore
      }
      recognition = null;
    }
    onStateChange('idle');
  }

  function start() {
    if (!RecognitionCtor) {
      onError('Tento prohlížeč nepodporuje hlasové ovládání. Použijte Chrome nebo Safari.');
      return false;
    }
    if (listening) {
      stop();
      return false;
    }

    listening = true;
    startInstance();
    return true;
  }

  function startInstance() {
    if (!listening || !RecognitionCtor) return;
    const rec = new RecognitionCtor();
    rec.lang = 'cs-CZ';
    rec.interimResults = true;
    rec.maxAlternatives = 5;
    rec.continuous = continuousMode;
    recognition = rec;

    rec.onstart = () => {
      onStateChange('listening');
    };

    rec.onresult = (event) => {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const alternatives = [];
        for (let a = 0; a < result.length; a++) {
          alternatives.push(result[a].transcript);
        }

        if (!result.isFinal) {
          onInterim(alternatives[0] || '');
          continue;
        }

        const parsed = parseCzechVoiceCommand(alternatives, getMembers(), {
          requireTrigger: continuousMode,
        });

        if (parsed) {
          // Deduplicate accidental double-fire within 1.4s
          const sig = `${parsed.member.id}:${parsed.count}:${normalizeCzech(parsed.transcript)}`;
          const now = Date.now();
          if (sig === lastLoggedSignature && now - lastLoggedAt < 1400) {
            continue;
          }
          lastLoggedSignature = sig;
          lastLoggedAt = now;

          playConfirmChime();
          onMatch(parsed);

          if (!continuousMode) {
            stop();
            return;
          }
        } else if (!continuousMode) {
          onNoMatch(alternatives[0] || '');
          stop();
          return;
        }
      }
    };

    rec.onerror = (event) => {
      const err = event && event.error ? event.error : 'unknown';
      if (err === 'aborted') return;
      if (err === 'no-speech') {
        if (continuousMode && listening) return;
        onError('Nic nebylo slyšet. Zkuste to znovu a řekněte např. „Vilém čárka“.');
        stop();
        return;
      }
      if (err === 'not-allowed' || err === 'service-not-allowed') {
        onError('Přístup k mikrofonu je zakázaný. Povolte mikrofon v prohlížeči.');
        stop();
        return;
      }
      if (err === 'network') {
        onError('Hlasové rozpoznávání vyžaduje připojení k internetu.');
        stop();
        return;
      }
      onError('Nepodařilo se spustit hlasové rozpoznávání.');
      stop();
    };

    rec.onend = () => {
      if (listening && continuousMode) {
        restartTimer = setTimeout(() => {
          if (listening && continuousMode) startInstance();
        }, 220);
      } else {
        listening = false;
        recognition = null;
        onStateChange('idle');
      }
    };

    try {
      rec.start();
    } catch {
      onError('Mikrofon se nepodařilo spustit. Zkuste kliknout znovu.');
      stop();
    }
  }

  return {
    start,
    stop,
    setContinuous,
    isListening: () => listening,
  };
}
