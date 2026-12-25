/* ================================================================
   BULK QUESTION IMPORT MODULE v3 (MODULAR PIPELINE ARCHITECTURE)
   ================================================================ */

(function () {
  'use strict';

  // ── STATE ──────────────────────────────────────────────────────
 const state = {
  rawText: '',
  parsedQuestions: [],
  existingQuestions: [],

  // FAST duplicate lookup
  duplicateMap: new Map(),

  historyStack: [],
  historyIndex: -1,
  autoSaveTimer: null,
  debounceTimer: null,
  duplicateRequestId: 0,
  duplicateCheckPromise: Promise.resolve(),
  // Grand Test / Previous Year: duplicates are checked for the whole paper.
  paperDuplicate: null,
  // Large imports: progressive card drawing and on-screen-only maths.
  renderToken: 0,
  finishCardRender: null,
  lazyCardMath: true,
  // Questions already saved by an import that stopped part-way, so a retry
  // never saves them twice (and a Grand Test keeps the same GT name).
  partiallySaved: new Map(), // question identity -> how many copies were saved
  partialGrandTestPaper: '',
  // Grand Test papers are named automatically by the server, numbered
  // separately per exam type (NEET GT1, JEE GT1, KCET GT1…).
  autoGrandTestPaper: '',
  autoGrandTestPaperExam: '',
  autoGrandTestPaperLoad: null,
  wordWrap: true,
  filterSearch: '',
  filterType: '',
  filterDiff: '',
  filterStatus: '',
  filterDup: '',
  editingIndex: null,
  // Changes every time the edit popup opens or closes, so an image that
  // finishes uploading late is never added to a different question.
  editSession: 0,
  pendingEditImages: 0,
  matchEdit: null,
  // Keep the preview list where it is when cards are redrawn.
  cardFilterKey: '',
  resetCardScroll: false,
  forgetEdits: false,

  // Prevent duplicate event listeners
  initialized: false,
  editorInitialized: false,
};

  // ── SEPARATE IMPORT PAGES (added) ─────────────────────────────────
  // Chapter-wise, Previous Year and Grand Test imports each open from their
  // own sidebar entry and keep their own editor draft. Chapter-wise keeps the
  // original draft key so existing drafts are not lost.
  function draftKeyFor(mode) {
    return !mode || mode === 'chapter' ? 'bq_draft_v2' : 'bq_draft_v2_' + mode;
  }
  function draftKey() {
    return draftKeyFor(val('bqImportMode') || 'chapter');
  }
  function setImportMode(mode) {
    const select = document.getElementById('bqImportMode');
    if (!select) return;
    const next = ['chapter', 'grand_test', 'previous_year'].includes(mode) ? mode : 'chapter';
    const previous = select.value || 'chapter';
    if (state.importModeSet && previous === next) return;
    const ta = document.getElementById('bqTextarea') || document.getElementById('bulkEditorTextarea');
    clearTimeout(state.autoSaveTimer);
    if (ta && state.importModeSet) {
      try { localStorage.setItem(draftKeyFor(previous), ta.value); } catch (_) {}
    }
    select.value = next;
    state.importModeSet = true;
    state.paperDuplicate = null;
    state.parsedQuestions = [];
    state.duplicateRequestId++;
    if (ta) {
      let draft = '';
      try { draft = localStorage.getItem(draftKeyFor(next)) || ''; } catch (_) {}
      ta.value = draft;
      state.historyStack = [draft];
      state.historyIndex = 0;
      const ln = document.getElementById('bqLineNumbers');
      if (ln) {
        const count = draft.split('\n').length;
        let nums = '';
        for (let i = 1; i <= count; i++) nums += i + '\n';
        ln.textContent = nums;
        ln.scrollTop = 0;
      }
    }
    renderPaperDuplicate();
  }

  // ── METADATA PANEL HELPERS ───────────────────────────────────────
  function getMeta() {
    const sEl = document.getElementById('bqMetaSubject') || document.getElementById('subject');
    const kEl = document.getElementById('bqMetaClass') || document.getElementById('klass');
    const cEl = document.getElementById('bqMetaChapter') || document.getElementById('chapter');
    const eEl = document.getElementById('bqMetaExam');
    const importMode = val('bqImportMode') || 'chapter';
    const coverage = val('bqMetaCoverage') || 'Subject-wise';

    const isGrandTest = importMode === 'grand_test';
    const isPreviousYear = importMode === 'previous_year';
    return {
      importMode,
      isGrandTest,
      isPreviousYear,
      isPaperSet:      isGrandTest || isPreviousYear,
      coverage,
      subject:        sEl && sEl.value ? sEl.value.trim() : 'Physics',
      klass:          kEl && kEl.value ? kEl.value.trim() : '',
      chapter:        cEl && cEl.value ? cEl.value.trim() : '',
      exams:          eEl && eEl.value ? [eEl.value.trim()] : ['NEET'],
      language:       val('bqMetaLanguage') || 'English',
      source:         val('bqMetaSource') || '',
      referenceBook:  val('bqMetaRefBook') || '',
      author:         val('bqMetaAuthor') || '',
      defaultMarks:   val('bqMetaMarks') || '4',
      negMarks:       val('bqMetaNegMarks') || '1',
      defaultDiff:    val('bqMetaDiff') || 'Medium',
      // Previous Year paper details typed in the boxes (override @paper/@year).
      pyqPaper:       isPreviousYear ? (val('bqPyqPaper') || '').trim() : '',
      pyqYear:        isPreviousYear ? (val('bqPyqYear') || '').trim() : '',
      pyqSession:     isPreviousYear ? (val('bqPyqSession') || '').trim() : '',
    };
  }

  function val(id) {
    const el = document.getElementById(id);
    return el ? el.value.trim() : '';
  }

  function selectedBulkChapter(meta) {
    if (meta.isGrandTest) return 'Full Syllabus';
    if (meta.isPreviousYear) return 'Previous Year Questions';
    const key = `${meta.subject}-${meta.klass}`;
    const chapters = (window.BULK_NCERT_CHAPTERS && window.BULK_NCERT_CHAPTERS[key]) || [];
    return chapters.includes(meta.chapter) ? meta.chapter : '';
  }

  function selectedBulkClass(meta) {
    if (meta.isPaperSet) return 'Full Syllabus';
    const classSelect = document.getElementById('bqMetaClass');
    if (!classSelect || !meta.klass) return '';
    return Array.from(classSelect.options).some(option => option.value === meta.klass)
      ? meta.klass
      : '';
  }

  function extractGrandTestHeader(rawText) {
    let paper = '';
    let year = '';
    let session = '';
    const cleanLines = [];
    String(rawText || '').split('\n').forEach(line => {
      const paperMatch = line.match(/^\s*@paper\s*[:=]\s*(.+?)\s*$/i);
      const yearMatch = line.match(/^\s*@year\s*[:=]\s*(\d{4})\s*$/i);
      // Previous Year: JEE session/shift or NEET/KCET series/code (optional).
      const sessionMatch = line.match(/^\s*@(?:session|series|shift|code)\s*[:=]\s*(.+?)\s*$/i);
      if (sessionMatch) {
        if (!session) session = sessionMatch[1].trim();
        return;
      }
      if (paperMatch) {
        if (!paper) paper = paperMatch[1].trim();
        return;
      }
      if (yearMatch) {
        if (!year) year = yearMatch[1];
        return;
      }
      cleanLines.push(line);
    });
    return { paper, year, session, cleanText: cleanLines.join('\n') };
  }

  // Assertion/Reason label clean-up (added). Runs before the unchanged
  // detection and parsing pipeline and only rewrites lines that START with a
  // wrapped or combined Assertion/Reason label, e.g.
  //   \textbf{Assertion (A):} text   -> Assertion (A): text
  //   **Reason (R):** text            -> Reason (R): text
  //   Assertion (A): x  Reason (R): y -> two separate lines
  // Every other line is returned exactly as written.
  const AR_WRAPPED_LABEL_RE = /^(\s*(?:\d{1,4}\s*[.)]\s*)?)(?:\\textbf\s*\{|\*\*|__)\s*((?:Assertion|Reason)(?:\s*\([AR]\))?\s*[:.\-–—]?)\s*(?:\}|\*\*|__)\s*([:.\-–—])?\s*/i;
  const AR_SAME_LINE_RE = /^(\s*(?:\d{1,4}\s*[.)]\s*)?Assertion(?:\s*\(A\))?\s*[:.\-–—].*?\S)\s+(Reason(?:\s*\(R\))?\s*[:.\-–—]\s*\S.*)$/;

  // Pasted AI output (added): drop Markdown code-fence lines (``` or
  // ```text) and unwrap bold metadata such as **@class: 11** or
  // **@class:** 11, so the first question is not lost or split off.
  function cleanPastedWrapper(rawText) {
    return String(rawText || '')
      .split('\n')
      .filter(line => !/^\s*(?:```|~~~)[\w-]*\s*$/.test(line))
      .map(line => line.replace(/^(\s*)(?:\*\*|__)(@[a-z_]+\s*:)(?:\*\*|__)?\s*(.*?)\s*(?:\*\*|__)?\s*$/i, '$1$2 $3'))
      .join('\n');
  }

  function normalizeAssertionReasonLabels(rawText) {
    return String(rawText || '').split('\n').map(line => {
      let out = line;
      const wrapped = out.match(AR_WRAPPED_LABEL_RE);
      if (wrapped) {
        let label = wrapped[2].trim();
        if (!/[:.\-–—]$/.test(label)) label += wrapped[3] || ':';
        out = wrapped[1] + label + ' ' + out.slice(wrapped[0].length);
      }
      const sameLine = out.match(AR_SAME_LINE_RE);
      if (sameLine) out = sameLine[1] + '\n' + sameLine[2];
      return out;
    }).join('\n');
  }

  // ── AUTOMATIC GRAND TEST PAPER NAME (added) ──────────────────────
  // Grand Test papers are not named in the LaTeX: the server returns the
  // next unique name for the selected exam type (NEET GT1, JEE GT1…).
  // Previous Year papers keep @paper/@year.
  // A name assigned for one exam type is dropped when another is selected.
  function syncGrandTestPaperExam() {
    const exam = val('bqMetaExam') || 'NEET';
    if (state.autoGrandTestPaperExam !== exam) {
      state.autoGrandTestPaperExam = exam;
      state.autoGrandTestPaper = '';
      state.autoGrandTestPaperLoad = null;
    }
    return exam;
  }

  function renderGrandTestPaperName() {
    const el = document.getElementById('bqGrandTestPaperName');
    if (!el) return;
    const isGrandTest = val('bqImportMode') === 'grand_test';
    el.style.display = isGrandTest ? '' : 'none';
    el.textContent = state.autoGrandTestPaper
      ? `Paper name (assigned automatically): ${state.autoGrandTestPaper}`
      : 'Paper name: assigning…';
  }

  async function fetchGrandTestPaperName(force) {
    const exam = syncGrandTestPaperExam();
    if (!force && state.autoGrandTestPaper) return state.autoGrandTestPaper;
    if (!force && state.autoGrandTestPaperLoad) return state.autoGrandTestPaperLoad;
    const load = (async () => {
      const result = await apiReq('/api/questions/grand-test/next-paper?exam=' + encodeURIComponent(exam));
      const paper = String(result?.paper || '').trim();
      if (!/^(NEET|JEE|KCET) GT\d+$/.test(paper)) throw new Error('Could not assign a Grand Test paper name.');
      // Ignore a late answer for an exam type that is no longer selected.
      if (state.autoGrandTestPaperExam === exam) state.autoGrandTestPaper = paper;
      return paper;
    })();
    state.autoGrandTestPaperLoad = load;
    try {
      return await load;
    } finally {
      if (state.autoGrandTestPaperLoad === load) state.autoGrandTestPaperLoad = null;
      renderGrandTestPaperName();
    }
  }

  function applyGrandTestPaperName(questions, paper) {
    (questions || []).forEach(q => {
      if (!q || !q.grandTest) return;
      q.source = paper;
      q.grandTest.paper = paper;
    });
  }

  function grandTestSubjects(coverage) {
    return {
      PCMB: ['Physics', 'Chemistry', 'Mathematics', 'Biology'],
      PCM: ['Physics', 'Chemistry', 'Mathematics'],
      PCB: ['Physics', 'Chemistry', 'Biology'],
    }[coverage] || [];
  }

  // ── QUESTION TYPE LABELS ──────────────────────────────────────────
  const QTYPE_LABELS = {
    mcq_single: 'Standard MCQ',
    mcq_multiple: 'Multiple Correct',
    statement_based: 'Statement Based',
    assertion_reason: 'Assertion Reason',
    match: 'Match Following / Matrix',
    matrix: 'Matrix Match',
    numerical: 'Numerical / Integer',
    integer: 'Integer Type',
    true_false: 'True / False',
    case_study: 'Case Study / Passage',
    paragraph: 'Paragraph Based',
    comprehension: 'Comprehension',
    diagram: 'Diagram Based',
    image: 'Image Based',
    table: 'Table Based',
    graph: 'Graph Based',
    sequence: 'Sequence Based',
    reasoning: 'Reasoning Based',
    data_interpretation: 'Data Interpretation',
    fill_blank: 'Fill in the Blank',
    multi_part: 'Multi-Part Question',
  };

  // Matrix is the same type as Match Following, and Integer the same as
  // Numerical (the server already stores each pair as one type).
  const COMBINED_QTYPES = { matrix: 'match', integer: 'numerical' };

  // ── OPTION & BOUNDARY PATTERNS ────────────────────────────────────
  const OPTION_LABEL_PATTERN = '(IV|III|II|I|[A-Da-d1-4])';
  const OPT_PATTERNS = [
    new RegExp(`^\\s*\\(${OPTION_LABEL_PATTERN}\\)\\s+`, 'i'),
    new RegExp(`^\\s*${OPTION_LABEL_PATTERN}[.\\):]\\s+`, 'i'),
    new RegExp(`^\\s*\\[${OPTION_LABEL_PATTERN}\\]\\s+`, 'i'),
    new RegExp(`^\\s*Option\\s+${OPTION_LABEL_PATTERN}\\s*[:\\.]\\s*`, 'i'),
  ];

  function canonicalOptionKey(value) {
    const key = String(value || '').trim().toUpperCase();
    return ({
      A: 'A', B: 'B', C: 'C', D: 'D',
      1: 'A', 2: 'B', 3: 'C', 4: 'D',
      I: 'A', II: 'B', III: 'C', IV: 'D',
    })[key] || null;
  }

  function canonicalOptionAnswers(value) {
    const raw = String(value || '').trim();
    const compactLetters = raw.match(/^\(?([A-D]{1,4})\)?$/i);
    const labels = compactLetters
      ? compactLetters[1].split('')
      : Array.from(raw.matchAll(/\b(IV|III|II|I|[A-D]|[1-4])\b/gi), match => match[1]);
    return Array.from(new Set(labels.map(canonicalOptionKey).filter(Boolean)));
  }

  function detectOptionKey(line, isFirstLine = false) {
    if (isFirstLine) return null; // First line of question is never an option!
    for (const pat of OPT_PATTERNS) {
      const m = line.match(pat);
      if (m) {
        return canonicalOptionKey(m[1]);
      }
    }
    return null;
  }

  function stripOptionPrefix(line) {
    for (const pat of OPT_PATTERNS) {
      if (pat.test(line)) return line.replace(pat, '').trim();
    }
    return line.trim();
  }

  function findFinalCompleteOptionStart(lines) {
    const candidates = [];

    for (let index = 0; index < lines.length; index++) {
      const line = (typeof lines[index] === 'string' ? lines[index] : lines[index].text).trim();
      if (!line || isAnsLine(line) || isSolLine(line)) break;
      const key = detectOptionKey(line, index === 0);
      if (key) candidates.push({ index, key });
    }

    const completeStarts = [];
    for (let start = 0; start < candidates.length; start++) {
      if (candidates[start].key !== 'A') continue;
      let expected = 1;
      for (let cursor = start + 1; cursor < candidates.length && expected < 4; cursor++) {
        const expectedKey = ['A', 'B', 'C', 'D'][expected];
        if (candidates[cursor].key === expectedKey) {
          expected += 1;
          continue;
        }
        if (candidates[cursor].key === 'A') break;
      }
      if (expected === 4) completeStarts.push(candidates[start].index);
    }

    return completeStarts.length ? completeStarts[completeStarts.length - 1] : -1;
  }

  const Q_START_PATTERNS = [
    /^\s*(?:Q|Question|Que|Problem|Item)\s*#?\s*(\d{1,4})?\s*[:\.]?\s*/i,
    /^\s*@question\s*[:\.]?\s*/i,
    /^\s*\d{1,4}\s*[.:)]\s+/,
  ];

  function looksLikeQStart(line) {
    return Q_START_PATTERNS.some(p => p.test(line));
  }

  function stripQNumber(line) {
    for (const p of Q_START_PATTERNS) {
      const m = line.match(p);
      if (m) return line.replace(p, '').trim();
    }
    return line.trim();
  }

  const ANS_PATTERNS = [
    /^\s*(?:Answer|Ans|Correct\s*Answer|Correct\s*Option|Ans\.:?)\s*[:\.\-]?\s*/i,
  ];

  const SOL_PATTERNS = [
    /^\s*(?:Solution|Detailed\s*Solution|Explanation|Reason|Working|Answer\s*Explanation|Sol\.|Expl\.)\s*[:\.\-]?/i,
  ];

  const IGNORE_PATTERNS = [
    /^\s*Page\s+\d+\s*of\s*\d+/i,
    /^\s*\d+\s*$/,
    /^\s*Coaching\s+Institute\s+Question\s+Bank/i,
  ];

  function shouldIgnoreLine(line) {
    return IGNORE_PATTERNS.some(p => p.test(line));
  }

  function isAnsLine(line) {
    return ANS_PATTERNS.some(p => p.test(line));
  }

  function isSolLine(line) {
    return SOL_PATTERNS.some(p => p.test(line));
  }

  function stripAnsPrefix(line) {
    for (const p of ANS_PATTERNS) {
      if (p.test(line)) return line.replace(p, '').trim();
    }
    return line.trim();
  }

  function stripSolPrefix(line) {
    for (const p of SOL_PATTERNS) {
      if (p.test(line)) return line.replace(p, '').trim();
    }
    return line.trim();
  }

  // ── INLINE METADATA TAG EXTRACTOR (@concept, @type, @difficulty, etc.) ──
  function extractInlineMetadata(lines) {
    const meta = {
      concept: null,
      type: null,
      difficulty: null,
      subject: null,
      chapter: null,
      klass: null,
      cleanLines: []
    };

    const tagPatterns = [
      { key: 'concept',    regex: /^\s*(?:@concept|@topic|concept|topic|sub-topic)\s*[:=]\s*(.+)/i },
      { key: 'type',       regex: /^\s*(?:@type|@qtype|type|question\s*type)\s*[:=]\s*(.+)/i },
      { key: 'difficulty', regex: /^\s*(?:@difficulty|@level|difficulty|level)\s*[:=]\s*(.+)/i },
      { key: 'subject',    regex: /^\s*(?:@subject|subject)\s*[:=]\s*(.+)/i },
      { key: 'chapter',    regex: /^\s*(?:@chapter|chapter)\s*[:=]\s*(.+)/i },
      { key: 'klass',      regex: /^\s*(?:@class|@klass|class|grade)\s*[:=]\s*(.+)/i },
    ];

    for (const item of lines) {
      const text = typeof item === 'string' ? item : item.text;
      let isTag = false;
      for (const { key, regex } of tagPatterns) {
        const match = text.match(regex);
        if (match) {
          meta[key] = match[1].trim();
          isTag = true;
          break;
        }
      }
      if (!isTag) {
        meta.cleanLines.push(item);
      }
    }

    return meta;
  }

  // ── COMPREHENSIVE CONCEPT DETECTION DICTIONARY ─────────────────────
  const CHAPTER_CONCEPTS_MAP = {
    'Alternating Current': ['lcr circuit', 'phasor', 'impedance', 'reactance', 'inductor', 'capacitor', 'rms voltage', 'resonance', 'peak voltage', 'power factor', 'transformer', 'ac generator'],
    'Electrostatics': ['coulomb law', 'electric field', 'potential difference', 'capacitor', 'gauss law', 'electric charge', 'electric dipole', 'equipotential'],
    'Kinematics': ['velocity', 'acceleration', 'displacement', 'projectile motion', 'relative motion', 'speed', 'distance', 'v-t graph', 'x-t graph'],
    'Laws of Motion': ['newtons laws', 'friction', 'tension', 'inertia', 'impulse', 'momentum', 'pulley system', 'free body diagram'],
    'Thermodynamics': ['entropy', 'enthalpy', 'gibbs free energy', 'hess law', 'internal energy', 'spontaneous process', 'first law', 'second law', 'heat capacity', 'calorimetry'],
    'Periodic Classification': ['electronegativity', 'ionization energy', 'atomic radius', 'electron affinity', 'pauling scale', 'mendeleev', 'modern periodic law', 's-block', 'p-block', 'd-block', 'f-block', 'periodicity', 'valency', 'effective nuclear charge', 'shielding effect'],
    'Chemical Bonding': ['hybridization', 'vsepr', 'dipole moment', 'bond order', 'molecular orbital theory', 'mot', 'resonance', 'lewis structure', 'covalent bond', 'ionic bond', 'hydrogen bonding', 'lattice energy', 'diamagnetic', 'paramagnetic'],
    'Atomic Structure': ['orbitals', 'quantum numbers', 'schrodinger equation', 'bohr model', 'de broglie', 'heisenberg uncertainty', 'photoelectric effect', 'spectrum', 'rydberg constant'],
    'Cell Biology': ['mitosis', 'meiosis', 'cell cycle', 'organelles', 'cell membrane', 'nucleus', 'mitochondria', 'ribosome', 'endoplasmic reticulum'],
    'Genetics': ['mendelian genetics', 'dna', 'rna', 'replication', 'transcription', 'translation', 'alleles', 'genes', 'chromosomes', 'pedigree analysis'],
    'Calculus': ['derivatives', 'integrals', 'limits', 'continuity', 'differential equations', 'rate of change', 'maxima and minima'],
  };

  function detectConcept(qText, selectedChapter, inlineConcept) {
    if (inlineConcept) {
      return { concept: inlineConcept, confidence: 100 };
    }

    const text = qText.toLowerCase();

    if (selectedChapter && selectedChapter !== 'General' && CHAPTER_CONCEPTS_MAP[selectedChapter]) {
      const keywords = CHAPTER_CONCEPTS_MAP[selectedChapter];
      const matches = keywords.filter(kw => text.includes(kw));
      if (matches.length > 0) {
        const best = matches[0].split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
        return { concept: best, confidence: Math.min(95, 75 + matches.length * 5) };
      }
      return { concept: selectedChapter, confidence: 70 };
    }

    for (const [chap, keywords] of Object.entries(CHAPTER_CONCEPTS_MAP)) {
      const matches = keywords.filter(kw => text.includes(kw));
      if (matches.length > 0) {
        const best = matches[0].split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
        return { concept: best, confidence: Math.min(95, 70 + matches.length * 5) };
      }
    }

    return { concept: (selectedChapter && selectedChapter !== 'General') ? selectedChapter : 'General Concept', confidence: 60 };
  }

  function detectDifficulty(qText, options, solution, inlineDiff) {
    if (inlineDiff) {
      const formatted = inlineDiff.charAt(0).toUpperCase() + inlineDiff.slice(1).toLowerCase();
      if (['Easy', 'Medium', 'Hard'].includes(formatted)) return formatted;
    }

    let score = 0;
    const combined = (qText + ' ' + (solution || '')).toLowerCase();
    if (qText.length > 350) score += 2;
    else if (qText.length > 180) score += 1;

    if (/calculate|determine|evaluate|find the value|derived/.test(combined)) score += 1;
    if (/\\frac|\\int|\\sum|\\sqrt|\\matrix/.test(combined)) score += 1;
    if (Object.keys(options || {}).length === 0) score += 1;
    if ((solution || '').length > 250) score += 1;

    if (score >= 4) return 'Hard';
    if (score >= 2) return 'Medium';
    return 'Easy';
  }

  // ================================================================
  // STAGE 1: QUESTION BOUNDARY DETECTION
  // ================================================================
  function blockHasQuestionBody(block) {
    if (!block || !block.lines || block.lines.length === 0) return false;
    const hasAnsOrSol = block.lines.some(l => isAnsLine(l.text) || isSolLine(l.text));
    if (hasAnsOrSol) return true;
    const hasOpts = block.lines.some((l, idx) => detectOptionKey(l.text, idx === 0));
    if (hasOpts) return true;

    const nonTagLines = block.lines.filter(l => {
      const t = l.text.trim();
      if (/^\s*(?:@chapter|chapter|unit|@topic|topic|@concept|concept|sub-topic|@type|@qtype|type|question\s*type|@subject|subject|@class|@klass|class|grade|@difficulty|@level|difficulty|level)\s*[:=]/i.test(t)) return false;
      if (/^\s*(?:Question|Q|Que|Problem|Item)\s*[:\.]?\s*$/i.test(t)) return false;
      return true;
    });
    return nonTagLines.length > 0;
  }

  function splitIntoRawBlocks(rawText) {
    const lines = rawText.split('\n');
    const blocks = [];
    let currentBlock = null;
    let inColumnSection = false;
    let inAnsOrSolSection = false;

    function isDelimiterLine(line) {
      return /^\s*(?:-{3,}|={3,}|_{3,}|\*{3,}|#{3,})\s*$/.test(line);
    }

    function isBlockStartHeader(line) {
      if (/^\s*(?:@topic|topic|@concept|concept|sub-topic)\s*[:=]/i.test(line)) return true;
      if (/^\s*(?:@type|@qtype|type|question\s*type)\s*[:=]/i.test(line)) return true;
      if (/^\s*(?:@subject|subject|@class|@klass|class|grade|@chapter|chapter)\s*[:=]/i.test(line)) return true;
      if (/^\s*@question\b/i.test(line)) return true;
      if (/^\s*(?:Q|Question|Que|Problem|Item)\s*#?\s*\d{1,4}\b/i.test(line)) return true;
      if (/^\s*\d{1,4}\s*[\.:\)]\s+/i.test(line)) return true;
      return false;
    }

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      const trimmed = rawLine.trim();

      if (!trimmed) continue;

      if (isDelimiterLine(trimmed)) {
        if (currentBlock && currentBlock.lines.length > 0) {
          blocks.push(currentBlock);
          currentBlock = null;
        }
        inColumnSection = false;
        inAnsOrSolSection = false;
        continue;
      }

      if (shouldIgnoreLine(trimmed)) continue;

      if (getFlexibleMatchColumnSide(trimmed)) {
        inColumnSection = true;
      }
      if (isAnsLine(trimmed) || isSolLine(trimmed)) {
        inAnsOrSolSection = true;
        inColumnSection = false;
      }

      let isNewQ = false;
      if (!currentBlock) {
        isNewQ = true;
      } else {
        const isHeader = isBlockStartHeader(trimmed);

        if (isHeader) {
          const isNumItem = /^\s*\d{1,4}\s*[\.:\)]\s+/i.test(trimmed);
          if (isNumItem && inColumnSection && !inAnsOrSolSection) {
            isNewQ = false;
          } else {
            isNewQ = blockHasQuestionBody(currentBlock);
          }
        } else if (/^\s*(?:Question|Q|Que|Problem|Item)\s*[:\.]?\s*$/i.test(trimmed)) {
          const hasAnsOrSol = inAnsOrSolSection || currentBlock.lines.some(l => isAnsLine(l.text) || isSolLine(l.text));
          const hasOpts = currentBlock.lines.some((l, idx) => detectOptionKey(l.text, idx === 0));
          if (hasAnsOrSol || hasOpts) {
            isNewQ = true;
          }
        }
      }

      if (isNewQ) {
        if (currentBlock && currentBlock.lines.length > 0) {
          blocks.push(currentBlock);
        }
        currentBlock = {
          lines: [{ text: trimmed, lineNumber: i + 1 }],
          startLine: i + 1
        };
        inColumnSection = false;
        inAnsOrSolSection = false;
      } else {
        currentBlock.lines.push({ text: trimmed, lineNumber: i + 1 });
      }
    }
    if (currentBlock && currentBlock.lines.length > 0) {
      blocks.push(currentBlock);
    }
    return blocks;
  }

  // ================================================================
  // STAGE 2: QUESTION TYPE DETECTION
  // ================================================================
  function detectBlockType(block) {
    const rawLines = block.lines.map(l => l.text);
    const inline = extractInlineMetadata(rawLines);

    // Explicit question-body labels are more reliable than a supplied @type.
    // This prevents Assertion/Reason and Statement I/II questions from being
    // interpreted as one another when their options or solutions mention the
    // other question type.
    const hasExplicitAssertion = rawLines.some(line =>
      /^\s*(?:Assertion(?:\s*\(A\))?|\(A\))\s*[:.\-–—]/i.test(line)
    );
    const hasExplicitReason = rawLines.some(line =>
      /^\s*(?:Reason(?:\s*\(R\))?|\(R\))\s*[:.\-–—]/i.test(line)
    );
    const hasExplicitStatementOne = rawLines.some(line =>
      /^\s*@?Statement\s*[-–—]?\s*\(?\s*(?:I|1|A)\s*\)?(?=\s*[:.\-)–—]|\s+|$)/i.test(line)
    );
    const hasExplicitStatementTwo = rawLines.some(line =>
      /^\s*@?Statement\s*[-–—]?\s*\(?\s*(?:II|2|B)\s*\)?(?=\s*[:.\-)–—]|\s+|$)/i.test(line)
    );

    if (hasExplicitStatementOne && hasExplicitStatementTwo) return 'statement_based';
    if (hasExplicitAssertion && hasExplicitReason) return 'assertion_reason';

    // Short "A: ... / R: ..." labels (added): only when both exist and there
    // is no "B:" line, so ordinary A:/B:/C:/D: option lists are unaffected.
    const shortLabel = letter => rawLines.some(line =>
      new RegExp('^\\s*(?:\\d{1,4}\\s*[.)]\\s*)?' + letter + '\\s*:', '').test(line)
    );
    if (shortLabel('A') && shortLabel('R') && !shortLabel('B')) return 'assertion_reason';

    if (inline.type) {
      const rawType = inline.type.toLowerCase().replace(/[^a-z0-9]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
      const typeMap = {
        mcq: 'mcq_single',
        mcq_single: 'mcq_single',
        single_correct: 'mcq_single',
        standard_mcq: 'mcq_single',
        mcq_single_correct: 'mcq_single',
        single: 'mcq_single',
        mcq_multiple: 'mcq_multiple',
        multiple_correct: 'mcq_multiple',
        mcq_multiple_correct: 'mcq_multiple',
        multiple: 'mcq_multiple',
        matrix: 'matrix',
        matrix_match: 'matrix',
        matrix_match_question: 'matrix',
        match: 'match',
        match_following: 'match',
        match_the_following: 'match',
        matching: 'match',
        assertion_reason: 'assertion_reason',
        assertion_and_reason: 'assertion_reason',
        assertion_reason_question: 'assertion_reason',
        assertion: 'assertion_reason',
        statement_based: 'statement_based',
        statement_based_question: 'statement_based',
        statement: 'statement_based',
        numerical: 'numerical',
        numerical_integer_type: 'numerical',
        numerical_type: 'numerical',
        float: 'numerical',
        integer: 'integer',
        integer_type: 'integer',
        integer_question: 'integer',
        true_false: 'true_false',
        true_or_false: 'true_false',
        tf: 'true_false',
        case_study: 'case_study',
        case_study_passage: 'case_study',
        passage: 'case_study',
        comprehension: 'case_study',
        diagram: 'diagram',
        diagram_based: 'diagram',
        diagram_based_question: 'diagram',
        graph: 'graph',
        graph_based: 'graph',
        table: 'table',
      };
      if (typeMap[rawType]) return typeMap[rawType];
    }

    const text = block.lines.map(l => l.text).join('\n');
     const matchColumnSides = block.lines
  .map(line => getFlexibleMatchColumnSide(line.text))
  .filter(Boolean);

const hasFlexibleMatchColumns =
  matchColumnSides.includes('left') &&
  matchColumnSides.includes('right');

    // 1. Matrix Match
    if (
  hasFlexibleMatchColumns &&
  (
    /\b[A-D]\s*(?:→|->|=>|-|:)\s*[1-4P-S]/i.test(text) ||
    /matrix\s+match/i.test(text)
  )
) {
  return 'matrix';
}

    // 2. Match the Following
    if (hasFlexibleMatchColumns) {
  return 'match';
}

    // 3. Assertion & Reason
    if (/\b(assertion|reason)\b.*\b(assertion|reason)\b/is.test(text) || /^A:\s*Assertion/i.test(text) || /\bassertion\s*\([aA]\)/i.test(text)) {
      return 'assertion_reason';
    }

    // 4. Statement Based
    if (/\bstatement\s*[-–—]?\s*\(?\s*(?:i|ii|1|2|a|b)\s*\)?(?=\s*[:.\-)–—]|\s|$)/i.test(text)) {
      return 'statement_based';
    }

    // 5. Case Study / Paragraph / Comprehension
    if (/\b(case\s+study|read\s+the\s+following\s+passage|comprehension|passage\s+based)\b/i.test(text)) {
      return 'case_study';
    }

    // 6. True / False
    if (/\btrue\b.*\bfalse\b/i.test(text) || block.lines.some(l => /^\s*(?:Ans|Answer)?\s*[:\.-]?\s*(True|False)\s*$/i.test(l.text))) {
      return 'true_false';
    }

    // 7. Multiple Correct
    if (/more\s+than\s+one\s+correct|multiple\s+correct/i.test(text) || /\bAns(?:wer)?\s*[:\.-]?\s*\(?[A-D]\s*[,;\s]\s*[A-D]\b/i.test(text)) {
      return 'mcq_multiple';
    }

    // 8. Diagram / Image
    if (/\b(diagram|circuit|figure|refer\s+to\s+the\s+image)\b/i.test(text) || /\{\{IMG::/i.test(text)) {
      return 'diagram';
    }

    // 9. Graph
    if (/\b(graph|curve|plot|v-t\s+graph|p-v\s+diagram)\b/i.test(text)) {
      return 'graph';
    }

    // 10. Table
    if (/\|.*\|.*\|/.test(text) || /\btable\b/i.test(text)) {
      return 'table';
    }

    // 11. Numerical / Integer (No A-D options found)
    const hasOptions = block.lines.some((l, idx) => detectOptionKey(l.text, idx === 0));
    if (!hasOptions) {
      const hasAnsNum = block.lines.some(l => isAnsLine(l.text) && /[-+]?\d+/.test(l.text));
      if (hasAnsNum || /\b(numerical|integer|find\s+the\s+value|calculate)\b/i.test(text)) {
        const ansLine = block.lines.find(l => isAnsLine(l.text));
        const rawAns = ansLine ? stripAnsPrefix(ansLine.text) : '';
        return /^\d+$/.test(rawAns.trim()) ? 'integer' : 'numerical';
      }
    }

    // Default Fallback
    return 'mcq_single';
  }

  // ================================================================
  // STAGE 3: MODULAR PARSER REGISTRY & INDEPENDENT DEDICATED PARSERS
  // ================================================================

  class BaseQuestionParser {
    createBaseObject(block, meta, overrides = {}) {
      const inline = extractInlineMetadata(block.lines);
      const qText = overrides.question || '';
      const solText = overrides.solutionText || '';
      const opts = overrides.options || {};

      // Chapter assignment is intentionally controlled only by the metadata dropdown.
      const finalSubject = meta.isPaperSet && meta.coverage === 'Subject-wise'
        ? meta.subject
        : (inline.subject || overrides.subject || meta.subject);
      const finalKlass   = selectedBulkClass(meta);
      const finalChapter = selectedBulkChapter(meta);
      
      const detectedConcept = meta.isPaperSet
        ? { concept: meta.coverage === 'Subject-wise' ? finalSubject : meta.coverage, confidence: 100 }
        : detectConcept(qText, finalChapter, inline.concept);
      const { concept, confidence } = detectedConcept;
      const difficulty = detectDifficulty(qText, opts, solText, inline.difficulty || overrides.difficulty);

      return {
        subject: finalSubject,
        klass: finalKlass,
        chapter: finalChapter,
        topic: concept,
        exams: meta.exams,
        language: meta.language,
        source: meta.source,
        referenceBook: meta.referenceBook,
        author: meta.author,
        marks: meta.defaultMarks,
        negMarks: meta.negMarks,
        difficulty: difficulty,
        qType: inline.type ? detectBlockType(block) : (overrides.qType || 'mcq_single'),
        question: qText,
        optA: overrides.optA || opts['A'] || '',
        optB: overrides.optB || opts['B'] || '',
        optC: overrides.optC || opts['C'] || '',
        optD: overrides.optD || opts['D'] || '',
        answer: overrides.answer || '',
        answers: overrides.answers || null,
        matrixAnswer: overrides.matrixAnswer || null,
        matchOptions: overrides.matchOptions || null,
        columnA: overrides.columnA || null,
        columnB: overrides.columnB || null,
        assertion: overrides.assertion || '',
        reason: overrides.reason || '',
        statement1: overrides.statement1 || '',
        statement2: overrides.statement2 || '',
        numAnswer: overrides.numAnswer || '',
        solutionText: solText,
        concept: concept,
        confidenceScore: confidence,
        grandSubjectFromLatex: Boolean(inline.subject),
        startLine: block.startLine,
        errors: [],
        isValid: true,
        isDuplicate: false,
        ignored: false,
        dupAction: 'skip',
        collapsed: false,
      };
    }

    parseStandard(block, meta) {
      const inline = extractInlineMetadata(block.lines);
      const lines = inline.cleanLines;
      const optionStartIndex = findFinalCompleteOptionStart(lines);
      let qLines = [];
      let solLines = [];
      let options = {};
      let answer = '';
      let mode = 'q';

      for (let i = 0; i < lines.length; i++) {
        let line = (typeof lines[i] === 'string' ? lines[i] : lines[i].text).trim();
        if (!line) continue;

        if (i === 0 || mode === 'q') {
          if (/^\s*(?:Question|Q|Que|Problem|Item)\s*[:\.]?\s*$/i.test(line)) {
            continue;
          }
          const stripped = stripQNumber(line);
          if (stripped !== line) line = stripped;
          if (!line) continue;
        }

        if (/^\s*(?:Options|Choices|Select\s+Option)\s*[:\.-]?\s*$/i.test(line)) {
          mode = 'opt';
          continue;
        }

        if (isAnsLine(line)) {
          mode = 'ans';
          const rawAns = stripAnsPrefix(line);
          const optionAnswers = canonicalOptionAnswers(rawAns);
          const booleanAnswer = rawAns.match(/\b(TRUE|FALSE)\b/i);
          if (optionAnswers.length) answer = optionAnswers[0];
          else if (booleanAnswer) answer = booleanAnswer[1].toUpperCase();
          continue;
        }

        if (isSolLine(line)) {
          mode = 'sol';
          const rest = stripSolPrefix(line);
          if (rest) solLines.push(rest);
          continue;
        }

        const optKey = i >= optionStartIndex && optionStartIndex >= 0
          ? detectOptionKey(line, i === 0)
          : null;
        if (optKey) {
          mode = 'opt';
          options[optKey] = stripOptionPrefix(line);
          continue;
        }

        if (mode === 'sol') {
          solLines.push(line);
        } else if (mode === 'opt') {
          const lastKey = Object.keys(options).pop();
          if (lastKey) options[lastKey] += ' ' + line;
          else qLines.push(line);
        } else {
          qLines.push(line);
        }
      }

      const qText = qLines.join('\n').trim();
      return this.createBaseObject(block, meta, {
        question: qText,
        options,
        answer,
        solutionText: solLines.join('\n').trim(),
      });
    }
  }

  // 1. Standard MCQ Parser
  class StandardMCQParser extends BaseQuestionParser {
    parse(block, meta) {
      const res = this.parseStandard(block, meta);
      res.qType = 'mcq_single';
      return res;
    }
  }

  // 2. Multiple Correct Parser
  class MultipleCorrectParser extends BaseQuestionParser {
    parse(block, meta) {
      const res = this.parseStandard(block, meta);
      res.qType = 'mcq_multiple';
      
      const answerLine = block.lines.find(line => isAnsLine(typeof line === 'string' ? line : line.text));
      const rawAns = answerLine
        ? stripAnsPrefix(typeof answerLine === 'string' ? answerLine : answerLine.text)
        : res.answer;
      const uniqueAnswers = canonicalOptionAnswers(rawAns);
      
      if (uniqueAnswers.length > 0) {
        res.answers = uniqueAnswers;
        res.answer = uniqueAnswers.join(', ');
      }
      return res;
    }
  }

  // 3. Assertion Reason Parser
  class AssertionReasonParser extends BaseQuestionParser {
    parse(block, meta) {
      const inline = extractInlineMetadata(block.lines);
      const lines = inline.cleanLines;
      const assertionLines = [];
      const reasonLines = [];
      let answer = '';
      let options = {};
      let solLines = [];
      let unclassifiedLines = [];
      let section = 'question';
      let assertionStarted = false;
      let reasonStarted = false;
      let lastOption = '';

      for (let i = 0; i < lines.length; i++) {
        let line = (typeof lines[i] === 'string' ? lines[i] : lines[i].text).trim();
        if (!line) continue;
        if (i === 0) line = stripQNumber(line);

        const aMatch = line.match(/^(?:Assertion(?:\s*\(A\))?|\(A\)|A)\s*[:.\-–—]\s*(.*)$/i);
        if (aMatch && !assertionStarted) {
          assertionStarted = true;
          section = 'assertion';
          if (aMatch[1].trim()) assertionLines.push(aMatch[1].trim());
          continue;
        }

        const rMatch = line.match(/^(?:Reason(?:\s*\(R\))?|\(R\)|R)\s*[:.\-–—]\s*(.*)$/i);
        if (rMatch && assertionStarted && !reasonStarted) {
          reasonStarted = true;
          section = 'reason';
          if (rMatch[1].trim()) reasonLines.push(rMatch[1].trim());
          continue;
        }

        if (isAnsLine(line)) {
          section = 'answer';
          const optionAnswers = canonicalOptionAnswers(stripAnsPrefix(line));
          if (optionAnswers.length) answer = optionAnswers[0];
          continue;
        }

        if (isSolLine(line)) {
          section = 'solution';
          const rest = stripSolPrefix(line);
          if (rest) solLines.push(rest);
          continue;
        }

        const optKey = detectOptionKey(line, false);
        if (optKey && reasonStarted) {
          section = 'options';
          lastOption = optKey;
          options[optKey] = stripOptionPrefix(line);
          continue;
        }

        if (section === 'assertion') assertionLines.push(line);
        else if (section === 'reason') reasonLines.push(line);
        else if (section === 'solution') solLines.push(line);
        else if (section === 'options' && lastOption) options[lastOption] += '\n' + line;
        else unclassifiedLines.push(line);
      }

      let assertion = assertionLines.join('\n').trim();
      let reason = reasonLines.join('\n').trim();
      const joined = unclassifiedLines.join('\n');

      // Preserve the legacy fallback for older imports without standalone
      // Assertion/Reason labels.
      if (!assertion) {
        const m = joined.match(/(?:Assertion|\(A\))\s*[:.\-–—]\s*([\s\S]*?)(?=\n\s*(?:Reason|\(R\))\s*[:.\-–—]|$)/i);
        if (m) assertion = m[1].trim();
      }
      if (!reason) {
        const m = joined.match(/(?:Reason|\(R\))\s*[:.\-–—]\s*([\s\S]*?)$/i);
        if (m) reason = m[1].trim();
      }
      if (!assertion && unclassifiedLines.length > 0) {
        assertion = unclassifiedLines[0];
        if (unclassifiedLines.length > 1 && !reason) reason = unclassifiedLines.slice(1).join('\n');
      }

      const qText = assertion ? `Assertion: ${assertion}\nReason: ${reason}` : joined;

      return this.createBaseObject(block, meta, {
        qType: 'assertion_reason',
        question: qText,
        assertion: assertion,
        reason: reason,
        options: options,
        answer: answer || 'A',
        solutionText: solLines.join('\n').trim(),
      });
    }
  }

  // 4. Statement Based Parser
 // 4. Statement Based Parser
class StatementBasedParser extends BaseQuestionParser {
  parse(block, meta) {
    const res = this.parseStandard(block, meta);
    res.qType = 'statement_based';

    const text = String(res.question || '')
      .replace(/\r\n?/g, '\n')
      .trim();

    // Supports:
    // Statement I:
    // Statement-II:
    // Statement-1:
    // Statement 2:
    // Statement (I):
    const s1Match = text.match(
      /(?:^|\n)\s*@?Statement\s*[-–—]?\s*\(?\s*(?:I|1|A)\s*\)?\s*[:.\-)—]?\s*([\s\S]*?)(?=\n\s*@?Statement\s*[-–—]?\s*\(?\s*(?:II|2|B)\s*\)?\b)/i
    );

    const s2Match = text.match(
      /(?:^|\n)\s*@?Statement\s*[-–—]?\s*\(?\s*(?:II|2|B)\s*\)?\s*[:.\-)—]?\s*([\s\S]*?)$/i
    );

    if (s1Match) {
      res.statement1 = s1Match[1].trim();
    }

    if (s2Match) {
      res.statement2 = s2Match[1].trim();
    }

    // Keep a safe question representation
    if (res.statement1 || res.statement2) {
      res.question =
        'Statement I: ' + (res.statement1 || '') +
        '\nStatement II: ' + (res.statement2 || '');
    }

    return res;
  }
}
   const MATCH_COLUMN_LEFT_LABELS = new Set([
  'a', '1', 'i', 'one', 'first', 'left'
]);

const MATCH_COLUMN_RIGHT_LABELS = new Set([
  'b', '2', 'ii', 'two', 'second', 'right'
]);

function getFlexibleMatchColumnSide(line) {
  const text = String(line || '')
    .replace(/\*\*/g, '')
    .trim();

  const match = text.match(
    /^(?:column|list)\s*[-–—:]?\s*[([{]?\s*([A-Za-z]+|\d+)\s*[)\]}]?\s*[:.\-–—]?\s*$/i
  );

  if (!match) return '';

  const label = match[1].toLowerCase();

  if (MATCH_COLUMN_LEFT_LABELS.has(label)) {
    return 'left';
  }

  if (MATCH_COLUMN_RIGHT_LABELS.has(label)) {
    return 'right';
  }

  return '';
}
   function parseFlexibleMatchRow(line) {

  const text = String(line || '').trim();

  if (!text) return null;

  const match = text.match(
    /^\s*(?:Row\s+)?(?:\(\s*([A-Za-z0-9]+)\s*\)|\[\s*([A-Za-z0-9]+)\s*\]|([A-Za-z0-9]+))\s*(?:[.:\-–—)]\s*|\s+)(.+)$/i
  );

  if (!match) return null;

  return {
    label: (match[1] || match[2] || match[3] || '').trim(),
    value: (match[4] || '').trim()
  };
}
  // 5. Matrix Match Parser (DEDICATED MATRIX ENGINE)
  class MatrixMatchParser extends BaseQuestionParser {
    parse(block, meta) {
      const inline = extractInlineMetadata(block.lines);
      const lines = inline.cleanLines;
      let qLines = [];
      let col1 = [];
      let col2 = [];
      let solLines = [];
      let matrixAnswerMap = {};
      let optionCombinations = {};
      let correctAnswer = '';
      let mode = 'q';

      for (let i = 0; i < lines.length; i++) {
        let line = (typeof lines[i] === 'string' ? lines[i] : lines[i].text).trim();
        if (!line) continue;

        if (i === 0) {
          line = stripQNumber(line);
        }

        if (/^\s*(?:Option\s+Combinations?|Options|Choices)\s*[:.-]?\s*$/i.test(line)) {
          mode = 'options';
          continue;
        }

        if (isAnsLine(line)) {
          mode = 'ans';
          const rawAnswer = stripAnsPrefix(line).trim();
          const singleOption = rawAnswer.match(/^\(?([A-D])\)?$/i);
          if (singleOption) correctAnswer = singleOption[1].toUpperCase();
          else this.extractMatrixPair(rawAnswer, matrixAnswerMap);
          continue;
        }

        if (isSolLine(line)) {
          mode = 'sol';
          const rest = stripSolPrefix(line);
          if (rest) solLines.push(rest);
          continue;
        }

        if (mode === 'ans') {
          if (/^\s*[A-D]\s*(?:→|->|=>|-|:)\s*[1-4]/i.test(line)) {
            this.extractMatrixPair(line, matrixAnswerMap);
          } else if (isSolLine(line)) {
            mode = 'sol';
            solLines.push(stripSolPrefix(line));
          }
          continue;
        }

        if (mode === 'sol') {
          solLines.push(line);
          continue;
        }

        const matchColumnSide = getFlexibleMatchColumnSide(line);

if (matchColumnSide === 'left') {
  mode = 'col1';
  continue;
}

if (matchColumnSide === 'right') {
  mode = 'col2';
  continue;
}

        // Header-free row format:
        // Row 1 ... Row 4 belong to Column A.
        // Row P ... Row S belong to Column B.
        const numberedRow = line.match(/^\s*Row\s*([1-4])\s*[:.\-)—]\s*(.+)$/i);
        if (numberedRow) {
          col1[Number(numberedRow[1]) - 1] = numberedRow[2].trim();
          mode = 'rows';
          continue;
        }

        const letterRow = line.match(/^\s*Row\s*([P-S])\s*[:.\-)—]\s*(.+)$/i);
        if (letterRow) {
          col2[letterRow[1].toUpperCase().charCodeAt(0) - 80] = letterRow[2].trim();
          mode = 'rows';
          continue;
        }

        const taggedOption = line.match(/^\s*@?option\s*([A-D])\s*[:.=]\s*(.+)$/i);
        const detectedOption = detectOptionKey(line, false);
        const isLetterOptionLine = /^\s*(?:\([A-D]\)|[A-D][.):]|\[[A-D]\]|Option\s+[A-D]\b)/i.test(line);
        if (taggedOption || (detectedOption && isLetterOptionLine && (mode === 'options' || (mode === 'col2' && col2.length > 0)))) {
          const key = taggedOption ? taggedOption[1].toUpperCase() : detectedOption;
          optionCombinations[key] = taggedOption ? taggedOption[2].trim() : stripOptionPrefix(line);
          mode = 'options';
          continue;
        }

        if (mode === 'options') {
          const lastKey = Object.keys(optionCombinations).pop();
          if (lastKey) optionCombinations[lastKey] += ' ' + line;
          continue;
        }

        // ------------------------------------------------------------
// FLEXIBLE MATCH / MATRIX ROW PARSER
// Accepts:
// A, B, C
// a, b, c
// (A), (B)
// [A], [B]
// P, Q, R
// 1, 2, 3
// (1), (2)
// i, ii, iii, iv
// (i), (ii)
// I, II, III
// A., A), A:, A-
// Row A, Row P, Row 1, Row i
// and similar labels
// ------------------------------------------------------------

function extractFlexibleMatchRows(rawLine) {
  if (window.QPMatchDisplay) {
    const rows = window.QPMatchDisplay.extractSequentialRows(rawLine);
    if (rows.length > 1) return rows;
    const outerRow = parseFlexibleMatchRow(rawLine);
    if (outerRow) {
      const nestedRows = window.QPMatchDisplay.extractSequentialRows(outerRow.value);
      if (nestedRows.length > 1) return nestedRows;
    }
  }
  return [];
}


// ------------------------------------------------------------
// COLUMN I / COLUMN A
// ------------------------------------------------------------

if (mode === 'col1') {

  const leadingRow = parseFlexibleMatchRow(line);
  const parsedRows = leadingRow ? extractFlexibleMatchRows(line) : [];

  if (parsedRows.length > 1) {

    parsedRows.forEach(value => {
      if (value) col1.push(value);
    });

  } else if (leadingRow) {

    col1.push(leadingRow.value);

  } else if (col1.length === 0) {

    // First unlabelled row
    col1.push(line);

  } else {

    // Continuation of previous row
    col1[col1.length - 1] += ' ' + line;

  }


// ------------------------------------------------------------
// COLUMN II / COLUMN B
// ------------------------------------------------------------

} else if (mode === 'col2') {

  const leadingRow = parseFlexibleMatchRow(line);
  const parsedRows = leadingRow ? extractFlexibleMatchRows(line) : [];

  if (parsedRows.length > 1) {

    parsedRows.forEach(value => {
      if (value) col2.push(value);
    });

  } else if (leadingRow) {

    col2.push(leadingRow.value);

  } else if (col2.length === 0) {

    // First unlabelled row
    col2.push(line);

  } else {

    // Continuation of previous row
    col2[col2.length - 1] += ' ' + line;

  }

}  else {
          qLines.push(line);
        }
      }

      col1 = col1.filter(value => String(value || '').trim());
      col2 = col2.filter(value => String(value || '').trim());

      // Remove the exam instruction ("Choose the correct answer from the
      // options given below:") when it was read as, or glued onto, a column item.
      const MATCH_INSTRUCTION_RE = /\s*(?:\(?[a-z]\)?[.)]\s*)?(?:(?:choose|select|pick|mark|identify)\s+)?(?:the\s+)?correct\s+(?:answer|option|match(?:ing)?|code)s?\s+(?:from|using|with|out\s+of)\s+(?:the\s+)?(?:options?|codes?|choices?)\s+(?:given\s+)?below\s*[:.]?\s*$/i;
      const stripMatchInstruction = list => list
        .map(value => String(value || '').replace(MATCH_INSTRUCTION_RE, '').trim())
        .filter(Boolean);
      col1 = stripMatchInstruction(col1);
      col2 = stripMatchInstruction(col2);

      const ansParts = [];
      ['A', 'B', 'C', 'D'].forEach(k => {
        if (matrixAnswerMap[k] && matrixAnswerMap[k].length > 0) {
          ansParts.push(`${k} → ${matrixAnswerMap[k].join(',')}`);
        }
      });
      const formattedAns = ansParts.join('; ');

      let fullQ = qLines.join('\n').trim();
      if (col1.length > 0 || col2.length > 0) {
        fullQ += '\n\n**Column I**\n' + col1.join('\n') + '\n\n**Column II**\n' + col2.join('\n');
      }

      return this.createBaseObject(block, meta, {
        qType: 'matrix',
        question: fullQ,
        columnA: col1,
        columnB: col2,
        matrixAnswer: Object.keys(optionCombinations).length ? null : matrixAnswerMap,
        matchOptions: optionCombinations,
        answer: correctAnswer || formattedAns,
        solutionText: solLines.join('\n').trim(),
      });
    }

    extractMatrixPair(line, map) {
      const cleaned = stripAnsPrefix(line);
      const regex = /([A-D])\s*(?:→|->|=>|-|:)\s*([1-4](?:\s*[,;&]\s*[1-4])*)/gi;
      let match;
      while ((match = regex.exec(cleaned)) !== null) {
        const key = match[1].toUpperCase();
        const vals = match[2].match(/[1-4]/g) || [];
        if (!map[key]) map[key] = [];
        vals.forEach(v => {
          if (!map[key].includes(v)) map[key].push(v);
        });
      }
    }
  }

  // 6. Match the Following Parser
  class MatchFollowingParser extends MatrixMatchParser {
    parse(block, meta) {
      const res = super.parse(block, meta);
      res.qType = 'match';
      return res;
    }
  }

  // 7. Numerical / Integer Parser
  class NumericalParser extends BaseQuestionParser {
    parse(block, meta) {
      const inline = extractInlineMetadata(block.lines);
      const lines = inline.cleanLines;
      let qLines = [];
      let solLines = [];
      let answer = '';
      let answerSeen = false;

      for (let i = 0; i < lines.length; i++) {
        let line = (typeof lines[i] === 'string' ? lines[i] : lines[i].text).trim();
        if (!line) continue;

        if (i === 0) {
          line = stripQNumber(line);
        }

        if (isAnsLine(line)) {
          answer = stripAnsPrefix(line).trim();
          answerSeen = true;
          continue;
        }

        if (isSolLine(line)) {
          const rest = stripSolPrefix(line);
          if (rest) solLines.push(rest);
          for (let j = i + 1; j < lines.length; j++) {
            const sLine = (typeof lines[j] === 'string' ? lines[j] : lines[j].text).trim();
            if (!sLine) continue;
            // "Ans:" written after the solution is still the answer.
            if (!answer && isAnsLine(sLine)) {
              answer = stripAnsPrefix(sLine).trim();
              continue;
            }
            solLines.push(sLine);
          }
          break;
        }

        // Text after the answer line (without a "Solution:" heading) is the
        // solution, not more question text.
        if (answerSeen) {
          solLines.push(line);
          continue;
        }

        qLines.push(line);
      }

      const qText = qLines.join('\n').trim();
      const numVal = answer.trim();

      return this.createBaseObject(block, meta, {
        qType: 'numerical',
        question: qText,
        answer: numVal,
        numAnswer: numVal,
        solutionText: solLines.join('\n').trim(),
      });
    }
  }

  // 8. True / False Parser
  class TrueFalseParser extends BaseQuestionParser {
    parse(block, meta) {
      const res = this.parseStandard(block, meta);
      res.qType = 'true_false';
      return res;
    }
  }

  // 9. Case Study / Passage Parser
  class CaseStudyParser extends BaseQuestionParser {
    parse(block, meta) {
      const res = this.parseStandard(block, meta);
      res.qType = 'case_study';
      return res;
    }
  }

  // Modular Registry
  const ParserRegistry = {
    parsers: {
      mcq_single:          new StandardMCQParser(),
      mcq_multiple:        new MultipleCorrectParser(),
      assertion_reason:    new AssertionReasonParser(),
      statement_based:     new StatementBasedParser(),
      matrix:              new MatrixMatchParser(),
      match:               new MatchFollowingParser(),
      numerical:           new NumericalParser(),
      integer:             new NumericalParser(),
      true_false:          new TrueFalseParser(),
      case_study:          new CaseStudyParser(),
      paragraph:           new CaseStudyParser(),
      comprehension:       new CaseStudyParser(),
      diagram:             new StandardMCQParser(),
      image:               new StandardMCQParser(),
      graph:               new StandardMCQParser(),
      table:               new StandardMCQParser(),
      sequence:            new StandardMCQParser(),
      reasoning:           new StandardMCQParser(),
      data_interpretation: new StandardMCQParser(),
      fill_blank:          new NumericalParser(),
      multi_part:          new StandardMCQParser(),
    },
    register(type, parserInstance) {
      this.parsers[type] = parserInstance;
    },
    get(type) {
      return this.parsers[type] || this.parsers['mcq_single'];
    }
  };

  // ================================================================
  // PIPELINE orchestrator
  // ================================================================
  function parseText(rawText) {
    const meta = getMeta();
    rawText = normalizeAssertionReasonLabels(cleanPastedWrapper(rawText));
    const grandTestHeader = meta.isPaperSet
      ? extractGrandTestHeader(rawText)
      : { paper: '', year: '', cleanText: rawText };
    
    // Stage 1: Question Boundary Detection
    const rawBlocks = splitIntoRawBlocks(grandTestHeader.cleanText);

    // Stage 2 & 3: Type Detection & Dispatch to Dedicated Parser
    const questions = rawBlocks.map(block => {
      const qType = detectBlockType(block);
      const parser = ParserRegistry.get(qType);
      const question = parser.parse(block, meta);
      question.qType = COMBINED_QTYPES[question.qType] || question.qType;
      // Exact LaTeX of this question: tells an edited question from untouched ones.
      question.rawKey = block.lines.map(line => line.text).join('\n');
      if (meta.isPaperSet) {
        // Grand Test papers carry no year; Previous Year papers keep the @year header.
        const paperYear = meta.isPreviousYear ? (meta.pyqYear || grandTestHeader.year) : '';
        const paperSession = meta.isPreviousYear ? (meta.pyqSession || grandTestHeader.session || '') : '';
        // Per-question @chapter is stored inside the paper metadata only; the
        // saved chapter column stays 'Full Syllabus' / 'Previous Year Questions'.
        const paperInline = extractInlineMetadata(block.lines);
        const paperChapter = paperInline.chapter || '';
        // Per-question @class (11 / 12) is stored the same way as @chapter.
        const paperClass = String(paperInline.klass || '').replace(/^class\s*/i, '').trim();
        // Grand Test: the paper name is assigned automatically (GT1, GT2…);
        // any @paper line is ignored. Previous Year keeps @paper as written.
        const paperName = meta.isGrandTest ? state.autoGrandTestPaper : (meta.pyqPaper || grandTestHeader.paper);
        // Per-question @concept (NCERT concept) is stored in the paper metadata.
        const paperConcept = String(paperInline.concept || '').trim();
        question.source = paperName;
        question.year = paperYear;
        question.paperChapter = paperChapter;
        question.paperClass = paperClass;
        question.paperConcept = paperConcept;
        const paperMetadata = {
          paper: paperName,
          year: paperYear,
          coverage: meta.coverage,
          klass: paperClass,
          chapter: paperChapter,
        };
        if (paperConcept) paperMetadata.concept = paperConcept;
        if (paperSession) {
          paperMetadata.session = paperSession;
          question.paperSession = paperSession;
        }
        if (meta.isGrandTest) question.grandTest = paperMetadata;
        if (meta.isPreviousYear) question.previousYear = paperMetadata;
      }
      return question;
    });

    return questions;
  }

  // ── VALIDATION ENGINE ─────────────────────────────────────────────
  function validateAll(questions) {
    const meta = getMeta();
    const selectedClass = selectedBulkClass(meta);
    const selectedChapter = selectedBulkChapter(meta);
    questions.forEach((q, idx) => {
      q.errors = [];
      const num = idx + 1;
      if (!q.subject && !meta.subject) q.errors.push(`Question #${num}: Subject is required.`);
      if (!selectedClass) q.errors.push(`Question #${num}: Class must be selected from the dropdown.`);
      if (!selectedChapter) q.errors.push(`Question #${num}: Chapter must be selected from the dropdown.`);
      if (meta.isPreviousYear && !q.source) q.errors.push(`Question #${num}: Paper name is required (Paper name box, or @paper once at the top).`);
      if (meta.isGrandTest && !q.source) q.errors.push(`Question #${num}: Grand Test paper name (GT) is still being assigned. Please wait a moment.`);
      if (meta.isGrandTest && !q.paperConcept) q.errors.push(`Question #${num}: @concept (NCERT concept) is required for every question.`);
      if (meta.isPreviousYear && !/^\d{4}$/.test(String(q.year || ''))) q.errors.push(`Question #${num}: Year must be a four-digit year (Year box, or @year once at the top).`);
      if (meta.isPaperSet && !['11', '12'].includes(q.paperClass)) q.errors.push(`Question #${num}: @class must be 11 or 12 for every question.`);
      if (meta.isPaperSet && !q.paperChapter) q.errors.push(`Question #${num}: @chapter is required for every question.`);
      if (meta.isPaperSet && meta.coverage !== 'Subject-wise' && !q.grandSubjectFromLatex) {
        q.errors.push(`Question #${num}: @subject is required for ${meta.coverage} papers.`);
      }
      const allowedGrandSubjects = grandTestSubjects(meta.coverage);
      if (meta.isPaperSet && allowedGrandSubjects.length && !allowedGrandSubjects.includes(q.subject)) {
        q.errors.push(`Question #${num}: ${q.subject} is not part of ${meta.coverage}.`);
      }
      if (!q.question || q.question.length < 5) q.errors.push(`Question #${num}: Question text is missing or too short.`);

      // TYPE-SPECIFIC VALIDATION RULES
      if (q.qType === 'mcq_single' || q.qType === 'mcq_multiple') {
        if (!q.optA) q.errors.push(`Question #${num}: Option A is missing.`);
        if (!q.optB) q.errors.push(`Question #${num}: Option B is missing.`);
        if (!q.answer) q.errors.push(`Question #${num}: Correct answer is missing.`);
        // Options that are really solution steps (AI output wrote the steps
        // as A:/B:/C:/D: for a question that has no options).
        const solutionLikeOption = ['A', 'B', 'C', 'D'].find(l => {
          const text = String(q['opt' + l] || '');
          return /\b(?:therefore|hence|thus|so)\b[^.]{0,40}\boption\s*\(?[A-D]\)?\s+(?:is|are)\s+(?:the\s+)?correct/i.test(text)
            || /^\s*for\s+option\s+\(?[A-D]\)?\b/i.test(text)
            || /[✓✔]\s*$/.test(text);
        });
        if (solutionLikeOption) {
          q.errors.push(`Question #${num}: Option ${solutionLikeOption} looks like solution text, not an answer choice. If this question has no options, use @type: numerical with "Ans:".`);
        }
      } else if (q.qType === 'matrix' || q.qType === 'match') {
        const hasMatMap = q.matrixAnswer && Object.keys(q.matrixAnswer).length > 0;
        if (!q.answer && !hasMatMap) {
          q.errors.push(`Question #${num}: Matrix/Match answer is missing.`);
        }
      } else if (q.qType === 'numerical' || q.qType === 'integer') {
        if (!q.answer && !q.numAnswer) {
          q.errors.push(`Question #${num}: Numerical answer is missing.`);
        }
      } else if (q.qType === 'true_false') {
        if (!q.answer) q.errors.push(`Question #${num}: Correct answer (True/False) is missing.`);
      }

      q.isValid = q.errors.length === 0;
    });
  }

function normalizeDuplicateQuestion(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—−]/g, '-')
    .replace(
      /^\s*(?:q(?:uestion)?\s*)?\d+\s*[.)\-:]\s*/i,
      ''
    )
    .replace(/\$\$/g, '')
    .replace(/\$/g, '')
    .replace(/\\\(/g, '')
    .replace(/\\\)/g, '')
    .replace(/\\\[/g, '')
    .replace(/\\\]/g, '')
    .replace(/\\,/g, '')
    .replace(/\\;/g, '')
    .replace(/\\!/g, '')
    .replace(/\\quad/g, ' ')
    .replace(/\\qquad/g, ' ')
    .replace(/\s*([,.;:?!])\s*/g, '$1')
    .replace(/\s*=\s*/g, '=')
    .replace(/\s*\+\s*/g, '+')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}



function normalizeForDuplicate(value) {

  return String(value || '')
    .toLowerCase()
    .normalize('NFKC')

    .replace(/<[^>]*>/g, '')

    .replace(/&nbsp;/gi, '')

    .replace(/[“”"'‘’]/g, '')

    .replace(/[–—−-]/g, '')

    .replace(/\$\$/g, '')
    .replace(/\$/g, '')

    .replace(/\\\(/g, '')
    .replace(/\\\)/g, '')
    .replace(/\\\[/g, '')
    .replace(/\\\]/g, '')

    .replace(/\\,/g, '')
    .replace(/\\;/g, '')
    .replace(/\\!/g, '')

    .replace(/\\quad/g, '')
    .replace(/\\qquad/g, '')

    // remove leading Q numbers
    .replace(
      /^(?:question|q)?\s*\d+\s*[.):\-]*/i,
      ''
    )

    // Remove ALL formatting characters/spaces.
    // Keep letters and numbers only.
    .replace(/[^\p{L}\p{N}]/gu, '')

    .trim();
}

function duplicateScopeKey(subject, klass, question) {
  const normalizedQuestion = normalizeForDuplicate(question);
  if (!normalizedQuestion) return '';
  return [subject, klass]
    .map(value => String(value || '').trim().toLowerCase())
    .concat(normalizedQuestion)
    .join('\u0000');
}

function checkDuplicates(
  questions
) {

  if (!Array.isArray(questions)) {
    return;
  }

  // Grand Test / Previous Year papers are checked as a whole paper
  // (checkPaperDuplicate), never question by question.
  if (getMeta().isPaperSet) {
    questions.forEach(question => {
      question.isDuplicate = false;
      question.existingId = null;
      question.overwriteId = null;
      question.duplicateReason = '';
      question.dupAction = '';
    });
    return;
  }

  const currentImport =
    new Map();


  for (
    let index = 0;
    index < questions.length;
    index++
  ) {

    const question =
      questions[index];

    const key = duplicateScopeKey(
      question.subject,
      question.klass,
      question.question
    );


    const previousExistingId =
      question.existingId || question.overwriteId || null;

    question.isDuplicate = false;
    question.existingId = null;
    question.duplicateReason = '';


    if (!key) {
      continue;
    }


    // ==================================
    // EXISTS IN DATABASE
    // ==================================

    const existingQuestion =
      state.duplicateMap.get(key);


    if (existingQuestion) {

      question.isDuplicate = true;

      question.existingId =
        existingQuestion.id || null;

      question.duplicateReason =
        'Already exists in database';

      continue;
    }

    if (previousExistingId) {
      question.isDuplicate = true;
      question.existingId = previousExistingId;
      question.duplicateReason = 'Existing database question being edited';
      continue;
    }


    // ==================================
    // DUPLICATE INSIDE CURRENT IMPORT
    // ==================================

    if (
      currentImport.has(key)
    ) {

      question.isDuplicate = true;

      question.duplicateReason =
        'Repeated inside current import';

      continue;
    }


    currentImport.set(
      key,
      index
    );
  }
}

function renderPaperDuplicate() {
  const box = document.getElementById('bqPaperDuplicate');
  if (!box) return;
  const info = state.paperDuplicate;
  const meta = getMeta();
  if (!meta.isPaperSet || !info) {
    box.style.display = 'none';
    box.textContent = '';
    return;
  }
  const label = p => [p.paper, p.year, p.session].filter(Boolean).join(' ');
  let tone = 'ok';
  let text = '';
  if (info.loading) {
    text = 'Checking whether this paper is already saved…';
  } else if (info.error) {
    tone = 'warn';
    text = 'Could not check for a duplicate paper: ' + info.error;
  } else if (info.full) {
    tone = 'dup';
    text = `⚠ Duplicate paper: all ${info.total} question(s) are already saved in ${label(info.full)} ` +
      `(${info.full.questions} question(s) saved). Importing again will create a second copy.`;
  } else if (info.partial.length || info.sameName) {
    tone = 'warn';
    const parts = info.partial.slice(0, 3).map(p => `${label(p)}: ${p.matched} of ${info.total}`);
    text = parts.length ? `Some questions already appear in saved paper(s) — ${parts.join('; ')}. ` : '';
    if (info.sameName) {
      text += `${label(info.sameName)} already has ${info.sameName.questions} saved question(s); these will be added to it.`;
    } else {
      text += 'This is not a full duplicate, so it can be imported as a new paper.';
    }
  } else {
    text = `✓ New paper: none of these ${info.total} question(s) are in a saved paper.`;
  }
  const colors = { ok: '#4caf7d', warn: '#e89c2b', dup: '#e05252' };
  box.style.display = '';
  box.style.color = colors[tone];
  box.style.borderColor = colors[tone];
  box.textContent = text;
}

async function checkPaperDuplicate(questions, requestId) {
  const meta = getMeta();
  const texts = (questions || []).filter(q => q && q.question && !q.ignored).map(q => q.question);
  if (!texts.length) {
    state.paperDuplicate = null;
    renderPaperDuplicate();
    return;
  }
  const header = questions.find(q => q && (q.source || q.year)) || {};
  state.paperDuplicate = { loading: true, total: texts.length, partial: [] };
  renderPaperDuplicate();
  try {
    const result = await apiReq('/api/questions/paper-duplicates', {
      method: 'POST',
      body: JSON.stringify({
        questionSet: meta.isGrandTest ? 'grand_test' : 'previous_year',
        paper: meta.isPreviousYear ? (header.source || '') : '',
        year: meta.isPreviousYear ? (header.year || '') : '',
        session: meta.isPreviousYear ? (header.paperSession || '') : '',
        questions: texts,
      }),
    });
    if (requestId !== state.duplicateRequestId) return;
    const total = Number(result.importedQuestions) || texts.length;
    const papers = Array.isArray(result.papers) ? result.papers : [];
    state.paperDuplicate = {
      total,
      full: papers.find(p => total > 0 && p.matched >= total) || null,
      partial: papers.filter(p => p.matched > 0 && p.matched < total),
      sameName: papers.find(p => p.sameName) || null,
    };
  } catch (error) {
    if (requestId !== state.duplicateRequestId) return;
    state.paperDuplicate = { error: error?.message || String(error), total: texts.length, partial: [] };
  }
  renderPaperDuplicate();
}

async function checkPreviousImports(questions, requestId) {
  if (getMeta().isPaperSet) {
    return checkPaperDuplicate(questions, requestId);
  }
  state.paperDuplicate = null;
  renderPaperDuplicate();
  const candidates = questions
    .filter(question => question && question.question)
    .map(question => ({
      subject: question.subject || '',
      klass: question.klass || '',
      question: question.question
    }));

  if (!candidates.length) {
    return;
  }

  try {
    const result = await apiReq('/api/questions/duplicates', {
      method: 'POST',
      body: JSON.stringify({ questions: candidates }),
    });

    if (requestId !== state.duplicateRequestId) {
      return;
    }

    state.duplicateMap.clear();
    for (const duplicate of (result.duplicates || [])) {
      if (duplicate.key) {
        state.duplicateMap.set(duplicate.key, duplicate);
      }
    }

    // Redraw only when the duplicate check changed something (added):
    // redrawing 300 identical cards is what froze large imports.
    const before = state.parsedQuestions.map(q => `${q.isDuplicate ? 1 : 0}|${q.dupAction || ''}|${q.existingId || ''}|${q.isValid ? 1 : 0}|${(q.errors || []).length}`).join(',');
    checkDuplicates(state.parsedQuestions);
    const after = state.parsedQuestions.map(q => `${q.isDuplicate ? 1 : 0}|${q.dupAction || ''}|${q.existingId || ''}|${q.isValid ? 1 : 0}|${(q.errors || []).length}`).join(',');
    if (before !== after) renderCards();
    else updateStats();
  } catch (error) {
    console.error('[BULK] Duplicate check failed:', error);
  }
}
  // ── KEEP EDITS WHEN THE LATEX CHANGES (added) ─────────────────────
  // The whole paper is parsed again after a LaTeX change. Questions whose own
  // LaTeX did not change keep everything done on their card (popup edits,
  // images, Select, collapse, duplicate choice). In the changed question the
  // new LaTeX wins only for the parts that were changed there.
  const CARD_EDIT_FIELDS = ['qType', 'concept', 'topic', 'difficulty', 'solutionText', 'question',
    'optA', 'optB', 'optC', 'optD', 'answer', 'numAnswer', 'assertion', 'reason',
    'columnA', 'columnB', 'matchOptions'];

  function isMatchType(type) {
    return type === 'match' || type === 'matrix';
  }
  function matchStem(text) {
    return String(text || '').split(/(?:^|\n\s*\n)\*\*Column\s+(?:I|A)\*\*/i)[0].trim();
  }
  function composeMatchQuestion(stem, columnA, columnB) {
    if (!columnA.length && !columnB.length) return stem;
    return stem + '\n\n**Column I**\n' + columnA.join('\n') + '\n\n**Column II**\n' + columnB.join('\n');
  }
  function snapshotCard(q) {
    const copy = {};
    CARD_EDIT_FIELDS.forEach(field => { copy[field] = JSON.stringify(q[field] ?? null); });
    return copy;
  }
  function recordCardEdits(q, before) {
    const edits = q.userEdits || {};
    const after = snapshotCard(q);
    CARD_EDIT_FIELDS.forEach(field => {
      if (before[field] === after[field]) return;
      edits[field] = { base: edits[field] ? edits[field].base : before[field], value: after[field] };
    });
    q.userEdits = edits;
  }
  function comparableField(field, json) {
    return field === 'question' ? matchStem(JSON.parse(json)) : json;
  }
  function carryCard(from, to) {
    to.ignored = from.ignored;
    to.collapsed = from.collapsed;
    const parsed = snapshotCard(to);
    const kept = {};
    Object.entries(from.userEdits || {}).forEach(([field, edit]) => {
      if (comparableField(field, parsed[field]) !== comparableField(field, edit.base)) return;
      to[field] = JSON.parse(edit.value);
      kept[field] = { base: parsed[field], value: edit.value };
    });
    if (Object.keys(kept).length) {
      to.userEdits = kept;
      if (isMatchType(to.qType) && ((to.columnA || []).length || (to.columnB || []).length)) {
        to.question = composeMatchQuestion(matchStem(to.question), to.columnA || [], to.columnB || []);
      } else if (to.qType === 'assertion_reason' && to.assertion) {
        to.question = 'Assertion: ' + to.assertion + '\nReason: ' + to.reason;
      }
    }
    if (from.subject === to.subject && from.klass === to.klass) {
      to.dupAction = from.dupAction;
      if (from.dupAction === 'overwrite' || to.userEdits) {
        to.existingId = from.existingId;
        to.overwriteId = from.overwriteId;
      }
    }
  }
  // Returns how many questions were recognised from the previous parse.
  function carryOverCards(previous, questions) {
    const byKey = new Map();
    previous.forEach((q, i) => {
      if (!byKey.has(q.rawKey)) byKey.set(q.rawKey, []);
      byKey.get(q.rawKey).push(i);
    });
    const source = questions.map(q => {
      const matches = byKey.get(q.rawKey);
      return matches && matches.length ? matches.shift() : -1;
    });
    // Changed questions: pair them by position between unchanged neighbours.
    for (let i = 0; i < source.length; i++) {
      if (source[i] !== -1) continue;
      let end = i;
      while (end < source.length && source[end] === -1) end++;
      const from = i > 0 ? source[i - 1] + 1 : 0;
      const to = end < source.length ? source[end] : previous.length;
      if (to - from === end - i) {
        for (let k = i; k < end; k++) source[k] = from + (k - i);
      }
      i = end;
    }
    const used = new Set();
    source.forEach((from, i) => {
      if (from === -1 || used.has(from)) return;
      used.add(from);
      carryCard(previous[from], questions[i]);
    });
    return used.size;
  }

  // ── RENDER ENGINE ──────────────────────────────────────────────────
  function autoWrapStandaloneLatex(text) {
    if (!text) return '';
    let i = 0;
    const n = text.length;
    let result = '';
    let buf = '';

    function processBuf(str) {
      return str.replace(/(?<![\$\w\\])(\\[a-zA-Z]+(?:\{[^{}]*\}|\[[^\[\]]*\])*)(?![\$\w\\])/g, (m) => {
        if (m === '\\n' || m === '\\r' || m === '\\t') return m;
        return `$${m}$`;
      });
    }

    while (i < n) {
      if (text[i] === '$') {
        const isDisplay = text[i + 1] === '$';
        const delim = isDisplay ? '$$' : '$';
        const end = text.indexOf(delim, i + delim.length);
        if (end !== -1) {
          if (buf) { result += processBuf(buf); buf = ''; }
          result += text.slice(i, end + delim.length);
          i = end + delim.length;
          continue;
        }
      }
      if (text.startsWith('\\(', i) || text.startsWith('\\[', i)) {
        const isDisplay = text.startsWith('\\[', i);
        const closeDelim = isDisplay ? '\\]' : '\\)';
        const end = text.indexOf(closeDelim, i + 2);
        if (end !== -1) {
          if (buf) { result += processBuf(buf); buf = ''; }
          result += text.slice(i, end + closeDelim.length);
          i = end + closeDelim.length;
          continue;
        }
      }
      buf += text[i];
      i++;
    }
    if (buf) result += processBuf(buf);
    return result;
  }

  // ── Large imports (added): card maths is rendered only when the card is
  // near the screen, so 300+ questions do not freeze the page. Cards far
  // below show plain text until they are scrolled into view.
  let lazyMathObserver = null;
  function getLazyMathObserver() {
    if (lazyMathObserver || typeof IntersectionObserver !== 'function') return lazyMathObserver;
    lazyMathObserver = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        const holder = entry.target;
        lazyMathObserver.unobserve(holder);
        fillLazyMath(holder);
      });
    }, { rootMargin: '900px 0px' });
    return lazyMathObserver;
  }
  function fillLazyMath(holder) {
    if (!holder || !holder.__bqText) return;
    const text = holder.__bqText;
    holder.__bqText = null;
    holder.classList.remove('bq-math-pending');
    holder.textContent = '';
    holder.appendChild(renderCardNodeNow(text));
  }
  function renderCardNode(text) {
    if (!text) return document.createTextNode('');
    const observer = state.lazyCardMath ? getLazyMathObserver() : null;
    if (!observer) return renderCardNodeNow(text);
    const holder = document.createElement('span');
    holder.className = 'bq-math-pending';
    holder.textContent = text;
    holder.__bqText = text;
    observer.observe(holder);
    return holder;
  }

  function renderCardNodeNow(text) {
    if (!text) return document.createTextNode('');

    const processedText = window.QbpContentRenderer
      ? window.QbpContentRenderer.ensureMathDelimiters(text)
      : autoWrapStandaloneLatex(text);
    const container = document.createElement('span');
    const parts = processedText.split(/({{IMG::[^}]+}})/g);

    parts.forEach(part => {
      if (part.startsWith('{{IMG::') && part.endsWith('}}')) {
        const imgUrl = part.slice(7, -2);
        const img = document.createElement('img');
        img.src = imgUrl;
        img.style.cssText = 'max-width:100%;max-height:220px;display:block;margin:6px 0;border-radius:6px;border:1px solid #2e364a;';
        container.appendChild(img);
      } else if (part) {
        if (typeof buildEquationFragment === 'function') {
          container.appendChild(buildEquationFragment(part));
        } else {
          container.appendChild(document.createTextNode(part));
        }
      }
    });

    return container;
  }

  function renderCard(q, idx) {
    const card = document.createElement('div');
    card.className = 'bq-card' +
      (q.isValid ? '' : ' is-invalid') +
      (q.isDuplicate ? ' is-duplicate' : '') +
      (q.ignored ? ' is-ignored' : '');
    card.id = 'bqCard_' + idx;

    const top = document.createElement('div');
    top.className = 'bq-card-top';

    top.appendChild(createBadge('num', '#' + (idx + 1)));
    top.appendChild(createBadge('type', QTYPE_LABELS[q.qType] || q.qType));
    top.appendChild(createBadge((q.difficulty || 'Medium').toLowerCase(), q.difficulty));
    top.appendChild(createBadge(q.isValid ? 'valid' : 'invalid', q.isValid ? '✓ Valid' : '✕ Invalid'));
    if (q.isDuplicate) top.appendChild(createBadge('dup', '⚠ Duplicate'));
    top.appendChild(createBadge('conf', 'AI Conf: ' + (q.confidenceScore || 70) + '%'));

    const acts = document.createElement('div');
    acts.className = 'bq-card-actions';

    const selLabel = document.createElement('label');
    selLabel.style.cssText = 'font-size:11px;color:var(--muted);display:flex;align-items:center;gap:4px;cursor:pointer;';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !q.ignored;
    cb.onchange = () => {
      q.ignored = !cb.checked;
      updateStats();
      renderCards();
    };
    selLabel.appendChild(cb);
    selLabel.appendChild(document.createTextNode('Select'));
    acts.appendChild(selLabel);

    acts.appendChild(createToolBtn(q.collapsed ? '▼' : '▲', 'Expand/Collapse', () => {
      q.collapsed = !q.collapsed;
      renderCards();
    }));
    acts.appendChild(createToolBtn('💾 Save', 'Import this question to Database', () => saveSingleQuestionToDb(idx)));
    acts.appendChild(createToolBtn('✎', 'Edit', () => openCardEditor(idx)));
    acts.appendChild(createToolBtn('✕', 'Delete', () => {
      state.parsedQuestions.splice(idx, 1);
      renderCards();
      updateStats();
    }, true));

    top.appendChild(acts);
    card.appendChild(top);

    const metaLine = document.createElement('div');
    metaLine.className = 'bq-card-meta';
    const visibleChapter = q.paperChapter ? q.paperChapter : typeof window.chapterDisplayName === 'function'
      ? window.chapterDisplayName(q.subject, q.klass, q.chapter)
      : (q.chapter || '');
    metaLine.textContent = (q.subject || '') + ' · Class ' + (q.paperClass || q.klass || '') + ' · Chapter: ' + visibleChapter + ((q.paperConcept || q.concept) ? ' · Concept: ' + (q.paperConcept || q.concept) : '') + (q.grandTest && q.source ? ' · Paper: ' + q.source : '');
    card.appendChild(metaLine);

    if (q.collapsed) return card;

    const body = document.createElement('div');
    body.className = 'bq-card-body';

    const qtext = document.createElement('div');
    qtext.className = 'bq-card-qtext';
    const visibleQuestion = q.qType === 'match'
      ? String(q.question || '').split(/\n\s*\n\*\*Column\s+(?:I|A)\*\*/i)[0].trim()
      : (q.question || '');
    if (visibleQuestion) qtext.appendChild(renderCardNode(visibleQuestion));
    body.appendChild(qtext);

    if (q.qType === 'match' && ((q.columnA || []).length || (q.columnB || []).length)) {
      const columns = document.createElement('div');
      columns.className = 'bq-match-columns';
      [['Column A', q.columnA || [], 'left'], ['Column B', q.columnB || [], 'right']].forEach(([title, rawEntries, labelType]) => {
        const column = document.createElement('div');
        column.className = 'bq-match-column';
        const heading = document.createElement('div');
        heading.className = 'bq-match-heading';
        heading.textContent = title;
        column.appendChild(heading);
        const reconstructed = window.QPMatchDisplay
          ? window.QPMatchDisplay.reconstructEntries(q, labelType, rawEntries)
          : { entries: rawEntries, labels: [] };
        const entries = reconstructed.entries;
        const labels = reconstructed.labels;
        entries.forEach((value, entryIndex) => {
          const row = document.createElement('div');
          row.className = 'bq-match-row';
          const label = document.createElement('span');
          label.className = 'bq-match-index';
          label.textContent = '(' + (labels[entryIndex] || (labelType === 'left' ? entryIndex + 1 : String.fromCharCode(97 + entryIndex))) + ')';
          const content = document.createElement('span');
          content.className = 'bq-match-value';
          content.appendChild(renderCardNode(value || ''));
          row.appendChild(label);
          row.appendChild(content);
          column.appendChild(row);
        });
        columns.appendChild(column);
      });
      body.appendChild(columns);

      const mappings = document.createElement('div');
      mappings.className = 'bq-card-opts';
      ['A', 'B', 'C', 'D'].forEach(letter => {
        const rawMapping = window.QPMatchDisplay ? window.QPMatchDisplay.optionFor(q, letter) : '';
        if (!rawMapping) return;
        const isCorrect = String(q.answer || '').trim().toUpperCase() === letter;
        const option = document.createElement('div');
        option.className = 'bq-opt' + (isCorrect ? ' correct' : '');
        option.appendChild(document.createTextNode(letter + ': '));
        option.appendChild(renderCardNode(window.QPMatchDisplay ? window.QPMatchDisplay.formatMapping(rawMapping) : rawMapping));
        if (isCorrect) option.appendChild(document.createTextNode(' ✓'));
        mappings.appendChild(option);
      });
      if (mappings.children.length) body.appendChild(mappings);
    }

    if (q.qType !== 'match' && (q.optA || q.optB || q.optC || q.optD)) {
      const optsGrid = document.createElement('div');
      optsGrid.className = 'bq-card-opts';
      ['A', 'B', 'C', 'D'].forEach(letter => {
        const optVal = q['opt' + letter];
        if (!optVal) return;
        const isCorrect = (q.answer || '').toUpperCase().includes(letter);
        const optEl = document.createElement('div');
        optEl.className = 'bq-opt' + (isCorrect ? ' correct' : '');
        optEl.appendChild(document.createTextNode(letter + ': '));
        optEl.appendChild(renderCardNode(optVal));
        if (isCorrect) {
          const ck = document.createElement('span');
          ck.textContent = ' ✓';
          optEl.appendChild(ck);
        }
        optsGrid.appendChild(optEl);
      });
      body.appendChild(optsGrid);
    }

    if (q.answer) {
      const ansEl = document.createElement('div');
      ansEl.className = 'bq-card-answer';
      ansEl.textContent = '✓ Correct Answer: ' + q.answer;
      body.appendChild(ansEl);
    }

    if (q.solutionText) {
      const solEl = document.createElement('div');
      solEl.className = 'bq-card-solution';
      solEl.appendChild(document.createTextNode('SOLUTION: '));
      solEl.appendChild(renderCardNode(q.solutionText));
      body.appendChild(solEl);
    }

    card.appendChild(body);

    if (q.errors && q.errors.length > 0) {
      const errBox = document.createElement('div');
      errBox.className = 'bq-card-errors';
      q.errors.forEach(e => {
        const item = document.createElement('div');
        item.className = 'bq-err-item';
        item.textContent = '⚠ ' + e;
        errBox.appendChild(item);
      });
      card.appendChild(errBox);
    }

    if (q.isDuplicate) {
      const dupBanner = document.createElement('div');
      dupBanner.className = 'bq-card-dup-banner';
      dupBanner.appendChild(document.createTextNode('⚠ Duplicate question detected in database. Action: '));
      ['skip', 'overwrite', 'keep_both'].forEach(act => {
        const btn = document.createElement('button');
        btn.className = 'bq-dup-btn' + (q.dupAction === act ? ' active' : '');
        btn.textContent = act.replace('_', ' ').toUpperCase();
        btn.onclick = () => {
          q.dupAction = act;
          if (act === 'overwrite' && q.existingId) {
            q.overwriteId = q.existingId;
          } else if (act !== 'overwrite') {
            q.overwriteId = null;
          }
          renderCards();
        };
        dupBanner.appendChild(btn);
      });
      card.appendChild(dupBanner);
    }

    return card;
  }

  function createBadge(cls, text) {
    const s = document.createElement('span');
    s.className = 'bq-badge ' + cls;
    s.textContent = text;
    return s;
  }

  function createToolBtn(text, title, onClick, isDanger) {
    const btn = document.createElement('button');
    btn.className = 'bq-tool-btn' + (isDanger ? ' danger' : '');
    btn.title = title;
    btn.textContent = text;
    btn.onclick = onClick;
    return btn;
  }

  function getFiltered() {
    const search = state.filterSearch.toLowerCase();
    return state.parsedQuestions.filter(q => {
      if (state.filterType && q.qType !== state.filterType) return false;
      if (state.filterDiff && (q.difficulty || 'Medium').toLowerCase() !== state.filterDiff) return false;
      if (state.filterStatus === 'valid' && !q.isValid) return false;
      if (state.filterStatus === 'invalid' && q.isValid) return false;
      if (state.filterDup === 'duplicate' && !q.isDuplicate) return false;
      if (state.filterDup === 'unique' && q.isDuplicate) return false;
      if (search && !(q.question || '').toLowerCase().includes(search) && !(q.concept || '').toLowerCase().includes(search)) return false;
      return true;
    });
  }

  function renderCards() {
    const container = document.getElementById('bqCardsContainer') || document.getElementById('bulkCardsContainer');
    if (!container) return;
    const filtered = getFiltered();
    // Redraws keep the list where the user left it: remember the first
    // visible card and put it back at the same height. A new filter or a
    // different paper starts from the top.
    const filterKey = [state.filterSearch, state.filterType, state.filterDiff, state.filterStatus, state.filterDup].join('|');
    const keepScroll = !state.resetCardScroll && filterKey === state.cardFilterKey && container.scrollTop > 0;
    state.cardFilterKey = filterKey;
    state.resetCardScroll = false;
    const previousScroll = keepScroll ? container.scrollTop : 0;
    const viewTop = keepScroll ? container.getBoundingClientRect().top : 0;
    const anchor = keepScroll
      ? Array.from(container.children).find(el => /^bqCard_\d+$/.test(el.id) && el.getBoundingClientRect().bottom > viewTop)
      : null;
    const anchorIndex = anchor ? Number(anchor.id.slice(7)) : -1;
    const anchorOffset = anchor ? anchor.getBoundingClientRect().top - viewTop : 0;
    if (filtered.length === 0) {
      container.innerHTML = '<div class="bq-empty"><div class="bq-empty-icon">📭</div><div class="bq-empty-text">' +
        (state.parsedQuestions.length === 0 ? 'Paste questions in the editor to parse and preview.' : 'No questions match the selected filters.') +
        '</div></div>';
      updateStats();
      renderErrorPanel();
      return;
    }

    // Large imports (added): draw the first cards now and the rest in small
    // time slices, so the page never stops responding. A newer render
    // cancels an older one that is still drawing.
    const token = ++state.renderToken;
    const indexOf = new Map(state.parsedQuestions.map((q, i) => [q, i]));
    const FIRST_BATCH = 20;
    const SLICE_MS = 12;
    let next = 0;
    const drawUntil = (stop, deadline) => {
      const frag = document.createDocumentFragment();
      while (next < filtered.length && next < stop && (!deadline || performance.now() < deadline)) {
        const q = filtered[next];
        frag.appendChild(renderCard(q, indexOf.get(q)));
        next++;
      }
      container.appendChild(frag);
    };

    container.innerHTML = '';
    const anchorPosition = anchorIndex >= 0 ? filtered.indexOf(state.parsedQuestions[anchorIndex]) : -1;
    const firstDraw = !keepScroll ? FIRST_BATCH : anchorPosition >= 0 ? anchorPosition + FIRST_BATCH : filtered.length;
    drawUntil(Math.min(firstDraw, filtered.length));
    if (keepScroll) {
      container.scrollTop = previousScroll;
      const card = anchorPosition >= 0 ? document.getElementById('bqCard_' + anchorIndex) : null;
      if (card) container.scrollTop += card.getBoundingClientRect().top - viewTop - anchorOffset;
    } else {
      container.scrollTop = 0;
    }
    state.finishCardRender = () => {
      if (token !== state.renderToken) return;
      drawUntil(filtered.length);
      state.finishCardRender = null;
    };
    const step = () => {
      if (token !== state.renderToken) return;
      drawUntil(filtered.length, performance.now() + SLICE_MS);
      if (next < filtered.length) setTimeout(step, 0);
      else state.finishCardRender = null;
    };
    if (next < filtered.length) setTimeout(step, 0);
    else state.finishCardRender = null;

    updateStats();
    renderErrorPanel();
  }

  function updateStats() {
    const qs = state.parsedQuestions;
    const total = qs.length;
    const valid = qs.filter(q => q.isValid && !q.ignored).length;
    const invalid = qs.filter(q => !q.isValid).length;
    const dup = qs.filter(q => q.isDuplicate).length;
    const ready = qs.filter(q => q.isValid && !q.ignored && (!q.isDuplicate || q.dupAction !== 'skip')).length;

    ['bqStatTotal', 'bulkStatTotal'].forEach(id => setTxt(id, total));
    ['bqStatValid', 'bulkStatValid'].forEach(id => setTxt(id, valid));
    ['bqStatInvalid', 'bulkStatInvalid'].forEach(id => setTxt(id, invalid));
    ['bqStatDup', 'bulkStatDup'].forEach(id => setTxt(id, dup));
    ['bqStatReady', 'bulkStatReady'].forEach(id => setTxt(id, ready));

    const fill = document.getElementById('bqProgressFill');
    if (fill) fill.style.width = total > 0 ? ((valid / total) * 100) + '%' : '0%';
  }

  function setTxt(id, val) {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  }

  function renderErrorPanel() {
    const panel = document.getElementById('bqErrorPanel') || document.getElementById('bulkErrorCard');
    const list = document.getElementById('bqErrorList') || document.getElementById('bulkErrorList');
    const count = document.getElementById('bqErrorCount') || document.getElementById('bulkErrorCount');
    if (!panel || !list) return;

    const allErrors = [];
    state.parsedQuestions.forEach(q => (q.errors || []).forEach(e => allErrors.push({ q, e })));

    if (allErrors.length === 0) {
      panel.style.display = 'none';
      return;
    }

    panel.style.display = 'block';
    if (count) count.textContent = allErrors.length + ' Issues';

    list.innerHTML = '';
    allErrors.forEach(({ q, e }) => {
      const idx = state.parsedQuestions.indexOf(q);
      const row = document.createElement('div');
      row.className = 'bq-error-row';
      row.innerHTML = '<span class="bq-err-qnum">Q#' + (idx + 1) + '</span><span class="bq-err-msg">' + escapeHtml(e) + '</span>';
      row.onclick = () => {
        if (state.finishCardRender) state.finishCardRender();
        const cardEl = document.getElementById('bqCard_' + idx);
        if (cardEl) cardEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      };
      list.appendChild(row);
    });
  }

  function escapeHtml(s) {
    return (s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function runParse() {
    const ta = document.getElementById('bqTextarea') || document.getElementById('bulkEditorTextarea');
    if (!ta) return;
    const text = ta.value;
    if (val('bqImportMode') === 'grand_test') syncGrandTestPaperExam();
    renderGrandTestPaperName();
    if (!text.trim()) {
      state.duplicateRequestId++;
      state.duplicateCheckPromise = Promise.resolve();
      state.parsedQuestions = [];
      state.paperDuplicate = null;
      renderPaperDuplicate();
      renderCards();
      return;
    }

    // Grand Test: get the automatic paper name first, then parse again.
    if (val('bqImportMode') === 'grand_test' && !state.autoGrandTestPaper && !state.autoGrandTestPaperLoad) {
      fetchGrandTestPaperName(false)
        .then(() => runParse(), err => {
          if (typeof showToast === 'function') showToast('Could not assign Grand Test paper name: ' + (err?.message || err), true);
        });
    }
    renderGrandTestPaperName();

    const questions = parseText(text);
    const recognised = state.forgetEdits ? 0 : carryOverCards(state.parsedQuestions, questions);
    state.forgetEdits = false;
    if (!recognised) state.resetCardScroll = true;
    validateAll(questions);
    checkDuplicates(
  questions
);
    state.parsedQuestions = questions;
    renderCards();

    const requestId = ++state.duplicateRequestId;
    state.duplicateCheckPromise = checkPreviousImports(questions, requestId);
  }

  function scheduleReparse() {

  clearTimeout(
    state.debounceTimer
  );

  state.debounceTimer =
    setTimeout(
      runParse,
      1200
    );
}

function initEditor() {

  if (
    state.editorInitialized
  ) {
    return;
  }


  const ta =
    document.getElementById(
      'bqTextarea'
    ) ||
    document.getElementById(
      'bulkEditorTextarea'
    );

  const ln =
    document.getElementById(
      'bqLineNumbers'
    ) ||
    document.getElementById(
      'bulkLineNumbers'
    );

  if (!ta) {
    return;
  }


  state.editorInitialized =
    true;
    

    let lineNumberCount = -1;
    function updateLineNumbers() {
      if (!ln) return;
      // Count newlines without splitting the whole text, and rebuild the
      // gutter only when the number of lines changes (large pastes).
      let count = 1;
      const value = ta.value;
      for (let i = value.indexOf('\n'); i !== -1; i = value.indexOf('\n', i + 1)) count++;
      if (count !== lineNumberCount || ln.textContent === '') {
        const parts = [];
        if (count > lineNumberCount && lineNumberCount > 0 && ln.textContent !== '') {
          // Lines added: append only the new numbers.
          for (let i = lineNumberCount + 1; i <= count; i++) parts.push(i);
          ln.appendChild(document.createTextNode(parts.join('\n') + '\n'));
        } else {
          for (let i = 1; i <= count; i++) parts.push(i);
          ln.textContent = parts.join('\n') + '\n';
        }
        lineNumberCount = count;
      }
      ln.scrollTop = ta.scrollTop;
    }

    ta.addEventListener('input', () => {
      updateLineNumbers();
      scheduleReparse();
      autoSave();
      scheduleHistorySave();
    });

    ta.addEventListener('scroll', () => {
      if (ln) ln.scrollTop = ta.scrollTop;
    });

    ta.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.key === 'z') {
        e.preventDefault();
        undoHistory();
      } else if (e.ctrlKey && e.key === 'y') {
        e.preventDefault();
        redoHistory();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        const start = ta.selectionStart;
        const end = ta.selectionEnd;
        ta.value = ta.value.substring(0, start) + '  ' + ta.value.substring(end);
        ta.selectionStart = ta.selectionEnd = start + 2;
        updateLineNumbers();
      }
    });

    const draft = localStorage.getItem(draftKey());
    if (draft) {
      ta.value = draft;
      updateLineNumbers();
      scheduleReparse();
    } else {
      updateLineNumbers();
    }
  }
let historySaveTimer = null;


function scheduleHistorySave() {

  clearTimeout(
    historySaveTimer
  );


  historySaveTimer =
    setTimeout(
      () => {

        const ta =
          document.getElementById(
            'bqTextarea'
          ) ||
          document.getElementById(
            'bulkEditorTextarea'
          );


        if (ta) {

          pushHistory(
            ta.value
          );
        }

      },
      800
    );
}
  function pushHistory(text) {
    if (state.historyStack[state.historyIndex] === text) return;
    state.historyStack = state.historyStack.slice(0, state.historyIndex + 1);
    state.historyStack.push(text);
    if (state.historyStack.length > 100) state.historyStack.shift();
    state.historyIndex = state.historyStack.length - 1;
  }

  function undoHistory() {
    if (state.historyIndex <= 0) return;
    state.historyIndex--;
    const ta = document.getElementById('bqTextarea') || document.getElementById('bulkEditorTextarea');
    if (ta) {
      ta.value = state.historyStack[state.historyIndex];
      scheduleReparse();
    }
  }

  function redoHistory() {
    if (state.historyIndex >= state.historyStack.length - 1) return;
    state.historyIndex++;
    const ta = document.getElementById('bqTextarea') || document.getElementById('bulkEditorTextarea');
    if (ta) {
      ta.value = state.historyStack[state.historyIndex];
      scheduleReparse();
    }
  }

  function autoSave() {
    clearTimeout(state.autoSaveTimer);
    state.autoSaveTimer = setTimeout(() => {
      const ta = document.getElementById('bqTextarea') || document.getElementById('bulkEditorTextarea');
      if (ta) localStorage.setItem(draftKey(), ta.value);
    }, 1500);
  }

  function toggleWordWrap() {
    state.wordWrap = !state.wordWrap;
    const ta = document.getElementById('bqTextarea') || document.getElementById('bulkEditorTextarea');
    const btn = document.getElementById('bqWrapBtn') || document.getElementById('bulkWrapBtn');
    if (ta) ta.classList.toggle('word-wrap', state.wordWrap);
    if (btn) btn.classList.toggle('active', state.wordWrap);
  }

  function clearEditor() {
    if (!confirm('Clear editor content?')) return;
    const ta = document.getElementById('bqTextarea') || document.getElementById('bulkEditorTextarea');
    if (ta) {
      ta.value = '';
      state.forgetEdits = true;
      pushHistory('');
      scheduleReparse();
    }
    localStorage.removeItem(draftKey());
  }

  function restoreSample() {
    const sampleMeta = getMeta();
    const paperHeader = sampleMeta.isPreviousYear ? `@paper: NEET
@year: 2024` : `@paper: ReNEET`;
    // Grand Test: paper name is automatic (GT1, GT2…), every question has
    // its own @concept. Previous Year sample is unchanged.
    const grandTestOnlySample = `@subject: Physics
@class: 12
@chapter: Current Electricity
@concept: Ohm's Law
@type: Standard MCQ
@difficulty: Medium

1. A 220 V battery is connected across a 110 ohm resistor. What is the current?
(A) 0.5 A
(B) 1 A
(C) 2 A
(D) 4 A
Answer: C
Solution: Using Ohm's law, I = V/R = 220/110 = 2 A.

---

@subject: Chemistry
@class: 11
@chapter: Classification of Elements and Periodicity in Properties
@concept: Electronegativity
@type: Standard MCQ
@difficulty: Medium

2. Which of the following has the highest electronegativity?
(A) F
(B) Cl
(C) Br
(D) I
Answer: A
Solution: Fluorine has the highest electronegativity in the periodic table.`;
    const grandTestSample = `${paperHeader}

@subject: Physics
@class: 12
@chapter: Current Electricity
@type: Standard MCQ
@difficulty: Medium

1. A 220 V battery is connected across a 110 ohm resistor. What is the current?
(A) 0.5 A
(B) 1 A
(C) 2 A
(D) 4 A
Answer: C
Solution: Using Ohm's law, I = V/R = 220/110 = 2 A.

---

@subject: Chemistry
@class: 11
@chapter: Classification of Elements and Periodicity in Properties
@type: Standard MCQ
@difficulty: Medium

2. Which of the following has the highest electronegativity?
(A) F
(B) Cl
(C) Br
(D) I
Answer: A
Solution: Fluorine has the highest electronegativity in the periodic table.`;

    const subjectWiseGrandTestSample = `${paperHeader}

@subject: ${sampleMeta.subject}
@class: 12
@chapter: Paste the chapter name here
@type: Standard MCQ
@difficulty: Medium

1. Paste the full-syllabus ${sampleMeta.subject} question here.
(A) Option A
(B) Option B
(C) Option C
(D) Option D
Answer: A
Solution: Paste the detailed solution here.`;

    const chapterSample = `@subject: Physics
@chapter: Alternating Current
@concept: LCR Circuit & Phasor Analysis
@type: Standard MCQ
@difficulty: Medium

1. A 220 V, 50 Hz a.c. generator is connected to an inductor and a 50 ohm resistance in series. The current in the circuit is 1.0 A. What is potential difference across inductor?
(A) 102.2 V
(B) 186.4 V
(C) 213.6 V
(D) 302 V
Answer: C
Solution: Voltage across resistor VR = IR = 1.0 x 50 = 50 V. Since V, VR, VL form a right triangle (90 deg phase difference): V^2 = VR^2 + VL^2 => 220^2 = 50^2 + VL^2 => 48400 = 2500 + VL^2 => VL = 213.6 V.

---

@concept: Matrix Matching
@type: matrix

2. Matrix Match Question
Column I
A. Sodium
B. Potassium
C. Calcium
D. Magnesium

Column II
1. Group 1
2. Group 2
3. Period 3
4. Period 4

Answer:
A → 1,3
B → 1,4
C → 2,4
D → 2,3

Solution: Sodium is Group 1, Period 3. Potassium is Group 1, Period 4. Calcium is Group 2, Period 4. Magnesium is Group 2, Period 3.

---

@concept: Light Propagation
@type: assertion_reason

3. Assertion: Light waves can travel through vacuum.
Reason: Light is an electromagnetic wave and does not require a material medium for propagation.
(A) Both A and R are true and R is correct explanation.
(B) Both A and R are true but R is not correct explanation.
(C) A is true but R is false.
(D) A is false but R is true.
Answer: A
Solution: Electromagnetic waves self-propagate through electric and magnetic field oscillations.`;
    const sample = sampleMeta.isGrandTest
      ? grandTestOnlySample
      : sampleMeta.isPaperSet
      ? (sampleMeta.coverage === 'Subject-wise' ? subjectWiseGrandTestSample : grandTestSample)
      : chapterSample;

    const ta = document.getElementById('bqTextarea') || document.getElementById('bulkEditorTextarea');
    if (ta) {
      ta.value = sample;
      state.forgetEdits = true;
      pushHistory(sample);
      scheduleReparse();
    }
  }

  // ── MATCH COLUMNS IN THE EDIT POPUP (added) ───────────────────────
  // Match / Matrix questions are edited as Column A and Column B rows, each
  // with its own image button, instead of one long question text.
  function addMatchEditRow(side, value, label) {
    const list = document.getElementById('bqEditCol' + side + 'Rows');
    if (!list) return;
    const n = list.children.length;
    const id = 'bqEditCol' + side + '_' + n;
    const wrap = document.createElement('div');
    wrap.style.cssText = 'margin-bottom:6px;';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:6px;';
    const tag = document.createElement('span');
    tag.style.cssText = 'font-size:11px;color:#8f9bba;min-width:22px;';
    tag.textContent = '(' + (label || (side === 'A' ? n + 1 : String.fromCharCode(97 + n))) + ')';
    const input = document.createElement('input');
    input.type = 'text';
    input.id = id;
    input.value = value || '';
    input.style.cssText = 'background:#1c2230;color:#fff;border:1px solid #2e364a;border-radius:6px;padding:6px 10px;flex:1;min-width:0;font-size:12px;';
    const attach = document.createElement('button');
    attach.type = 'button';
    attach.className = 'bq-img-attach-btn';
    attach.dataset.bqTarget = id;
    attach.title = 'Attach Image to Column ' + side + ' row ' + (n + 1);
    attach.textContent = '📷';
    row.append(tag, input, attach);
    const preview = document.createElement('div');
    preview.id = id + 'ImgPreview';
    preview.style.cssText = 'margin:4px 0 0 28px;display:flex;flex-wrap:wrap;gap:4px;';
    wrap.append(row, preview);
    list.appendChild(wrap);
  }

  function readMatchEditRows(side) {
    const list = document.getElementById('bqEditCol' + side + 'Rows');
    return list ? Array.from(list.querySelectorAll('input')).map(input => input.value.trim()).filter(Boolean) : [];
  }

  function showMatchEditor(q) {
    const block = document.getElementById('bqEditMatchBlock');
    if (!block) return;
    const shown = {};
    [['A', 'left', q.columnA], ['B', 'right', q.columnB]].forEach(([side, labelType, raw]) => {
      const rebuilt = window.QPMatchDisplay
        ? window.QPMatchDisplay.reconstructEntries(q, labelType, raw || [])
        : { entries: raw || [], labels: [] };
      document.getElementById('bqEditCol' + side + 'Rows').innerHTML = '';
      rebuilt.entries.forEach((value, i) => addMatchEditRow(side, value, rebuilt.labels[i]));
      while (document.getElementById('bqEditCol' + side + 'Rows').children.length < (rebuilt.entries.length || 4)) addMatchEditRow(side, '');
      shown[side] = JSON.stringify(readMatchEditRows(side));
    });
    block.style.display = 'grid';
    setVal('bqEditQuestion', matchStem(gVal('bqEditQuestion')));
    state.matchEdit = { shown };
  }

  function hideMatchEditor() {
    const block = document.getElementById('bqEditMatchBlock');
    if (block) block.style.display = 'none';
    ['A', 'B'].forEach(side => {
      const list = document.getElementById('bqEditCol' + side + 'Rows');
      if (list) list.innerHTML = '';
    });
    state.matchEdit = null;
  }

  // Question Type changed inside the popup: show or hide the columns.
  function onEditTypeChange() {
    const q = state.parsedQuestions[state.editingIndex];
    if (!q) return;
    const wantsColumns = isMatchType(gVal('bqEditQType'));
    if (wantsColumns && !state.matchEdit) {
      showMatchEditor(q);
    } else if (!wantsColumns && state.matchEdit) {
      setVal('bqEditQuestion', composeMatchQuestion(gVal('bqEditQuestion'), readMatchEditRows('A'), readMatchEditRows('B')));
      hideMatchEditor();
    }
    if (typeof window.bqSyncImagePreviews === 'function') window.bqSyncImagePreviews();
  }

  function openCardEditor(idx) {
    if (typeof Auth !== 'undefined' && Auth.can && !Auth.can('bulk_import')) {
      if (typeof showToast === 'function') showToast('Only Question Adders or Admins can prepare imports.', true);
      return;
    }
    clearTimeout(state.debounceTimer);
    state.debounceTimer = null;
    state.editingIndex = idx;
    const q = state.parsedQuestions[idx];
    if (!q) return;

    const modal = document.getElementById('bqEditModal') || document.getElementById('bulkEditModal');
    if (!modal) return;

    state.editSession++;
    state.pendingEditImages = 0;
    // Start from this question's own values only, so nothing typed or
    // attached for the previously edited question is left in the popup.
    hideMatchEditor();
    setVal('bqEditAssertion', q.assertion || '');
    setVal('bqEditReason', q.reason || '');
    setVal('bqEditQuestion', q.question || '');
    ['A', 'B', 'C', 'D'].forEach(letter => setVal('bqEditOpt' + letter, q['opt' + letter] || ''));

    const qType = q.qType || 'mcq_single';
    // Make sure the dropdown can show this question's type; a type with no
    // matching option would otherwise display blank and be saved as blank.
    const qTypeSelect = document.getElementById('bqEditQType');
    if (qTypeSelect && !Array.from(qTypeSelect.options).some(opt => opt.value === qType)) {
      const extra = document.createElement('option');
      extra.value = qType;
      extra.textContent = QTYPE_LABELS[qType] || qType.replace(/_/g, ' ').replace(/\b\w/g, ch => ch.toUpperCase());
      qTypeSelect.appendChild(extra);
    }
    setVal('bqEditQType', qType);
    setVal('bqEditConcept', q.concept || q.topic || '');
    setVal('bqEditDifficulty', q.difficulty || 'Medium');

    const arBlock = document.getElementById('bqEditARBlock');
    const qGroup = document.getElementById('bqEditQuestionGroup');
    const optsBlock = document.getElementById('bqEditOptionsBlock');
    const ansLabel = document.getElementById('bqEditAnswerLabel');

    if (qType === 'assertion_reason') {
      if (arBlock) arBlock.style.display = 'block';
      if (qGroup) qGroup.style.display = 'none';
      if (optsBlock) optsBlock.style.display = 'grid';
      if (ansLabel) ansLabel.textContent = 'Correct Option (e.g. A, B, C, D)';

      let ass = q.assertion || '';
      let rea = q.reason || '';
      if (!ass && q.question) {
        const aM = q.question.match(/(?:Assertion|\(A\)|A)\s*[:\.-]\s*([^\n]+(?:\n(?!Reason|\(R\)|R:)[^\n]+)*)/i);
        if (aM) ass = aM[1].trim();
      }
      if (!rea && q.question) {
        const rM = q.question.match(/(?:Reason|\(R\)|R)\s*[:\.-]\s*([^\n]+)+/i);
        if (rM) rea = rM[1].trim();
      }
      setVal('bqEditAssertion', ass);
      setVal('bqEditReason', rea);

      const defaultArOpts = {
        A: 'Both Assertion (A) and Reason (R) are true and Reason (R) is the correct explanation of Assertion (A).',
        B: 'Both Assertion (A) and Reason (R) are true but Reason (R) is NOT the correct explanation of Assertion (A).',
        C: 'Assertion (A) is true but Reason (R) is false.',
        D: 'Assertion (A) is false but Reason (R) is true.'
      };
      setVal('bqEditOptA', q.optA || defaultArOpts.A);
      setVal('bqEditOptB', q.optB || defaultArOpts.B);
      setVal('bqEditOptC', q.optC || defaultArOpts.C);
      setVal('bqEditOptD', q.optD || defaultArOpts.D);
      setVal('bqEditAnswer', q.answer || 'A');
    } else if (qType === 'numerical' || qType === 'integer') {
      if (arBlock) arBlock.style.display = 'none';
      if (qGroup) qGroup.style.display = 'block';
      if (optsBlock) optsBlock.style.display = 'none';
      if (ansLabel) ansLabel.textContent = 'Correct Numerical Value (e.g. 0.759 or 12)';

      setVal('bqEditQuestion', q.question || '');
      setVal('bqEditAnswer', q.numAnswer || q.answer || '');
    } else {
      if (arBlock) arBlock.style.display = 'none';
      if (qGroup) qGroup.style.display = 'block';
      if (optsBlock) optsBlock.style.display = 'grid';
      if (ansLabel) ansLabel.textContent = 'Correct Answer (e.g. A, or A,B, or 4.5)';

      setVal('bqEditQuestion', q.question || '');
      setVal('bqEditOptA', q.optA || '');
      setVal('bqEditOptB', q.optB || '');
      setVal('bqEditOptC', q.optC || '');
      setVal('bqEditOptD', q.optD || '');
      setVal('bqEditAnswer', q.answer || 'A');
      if (isMatchType(qType)) {
        // Option combinations of match questions are kept in matchOptions.
        ['A', 'B', 'C', 'D'].forEach(letter => setVal('bqEditOpt' + letter,
          window.QPMatchDisplay ? window.QPMatchDisplay.optionFor(q, letter) : (q['opt' + letter] || '')));
        showMatchEditor(q);
      }
    }

    setVal('bqEditSolution', q.solutionText || '');
    // Show only the images that belong to this question.
    if (typeof window.bqSyncImagePreviews === 'function') window.bqSyncImagePreviews();

    modal.style.display = 'flex';
    modal.classList.add('open');
  }

  function closeCardEditor() {
    const modal = document.getElementById('bqEditModal') || document.getElementById('bulkEditModal');
    if (modal) {
      modal.style.display = 'none';
      modal.classList.remove('open');
      modal.querySelectorAll('[id$="ImgPreview"]').forEach(el => { el.innerHTML = ''; });
    }
    state.editingIndex = null;
    state.editSession++;
    state.pendingEditImages = 0;
    hideMatchEditor();
  }

  function saveCardEditor() {
    const idx = state.editingIndex;
    if (idx === null || !state.parsedQuestions[idx]) {
      closeCardEditor();
      return;
    }
    if (state.pendingEditImages > 0) {
      if (typeof showToast === 'function') showToast('Image is still uploading. Please save again in a moment.', true);
      return;
    }
    clearTimeout(state.debounceTimer);
    state.debounceTimer = null;
    const q = state.parsedQuestions[idx];
    const beforeEdit = snapshotCard(q);
    const newType = gVal('bqEditQType') || state.parsedQuestions[idx]?.qType || 'mcq_single';
    q.qType = newType;
    q.concept = gVal('bqEditConcept');
    q.topic = q.concept;
    q.difficulty = gVal('bqEditDifficulty');
    q.solutionText = gVal('bqEditSolution');
    q.exams = getMeta().exams;

    if (newType === 'assertion_reason') {
      q.assertion = gVal('bqEditAssertion');
      q.reason = gVal('bqEditReason');
      q.question = 'Assertion: ' + q.assertion + '\nReason: ' + q.reason;
      q.optA = gVal('bqEditOptA') || 'Both Assertion (A) and Reason (R) are true and Reason (R) is the correct explanation of Assertion (A).';
      q.optB = gVal('bqEditOptB') || 'Both Assertion (A) and Reason (R) are true but Reason (R) is NOT the correct explanation of Assertion (A).';
      q.optC = gVal('bqEditOptC') || 'Assertion (A) is true but Reason (R) is false.';
      q.optD = gVal('bqEditOptD') || 'Assertion (A) is false but Reason (R) is true.';
      q.answer = gVal('bqEditAnswer') || 'A';
    } else if (newType === 'numerical' || newType === 'integer') {
      q.question = gVal('bqEditQuestion');
      q.numAnswer = gVal('bqEditAnswer');
      q.answer = q.numAnswer;
      q.optA = ''; q.optB = ''; q.optC = ''; q.optD = '';
    } else if (state.matchEdit) {
      // Rows are written back only when changed; the text copy of the columns
      // inside the question is kept in step with them.
      ['A', 'B'].forEach(side => {
        const rows = readMatchEditRows(side);
        if (JSON.stringify(rows) !== state.matchEdit.shown[side]) q['column' + side] = rows;
      });
      q.question = composeMatchQuestion(gVal('bqEditQuestion'), q.columnA || [], q.columnB || []);
      ['A', 'B', 'C', 'D'].forEach(letter => {
        const value = gVal('bqEditOpt' + letter);
        const current = window.QPMatchDisplay ? window.QPMatchDisplay.optionFor(q, letter) : (q['opt' + letter] || '');
        if (value === String(current).trim()) return;
        q.matchOptions = { ...(q.matchOptions || {}), [letter]: value };
        q['opt' + letter] = value;
      });
      q.answer = gVal('bqEditAnswer');
    } else {
      q.question = gVal('bqEditQuestion');
      q.optA = gVal('bqEditOptA');
      q.optB = gVal('bqEditOptB');
      q.optC = gVal('bqEditOptC');
      q.optD = gVal('bqEditOptD');
      q.answer = gVal('bqEditAnswer');
    }

    recordCardEdits(q, beforeEdit);

    validateAll(state.parsedQuestions);
    checkDuplicates(state.parsedQuestions);
    const requestId = ++state.duplicateRequestId;
    state.duplicateCheckPromise = checkPreviousImports(state.parsedQuestions, requestId);
    closeCardEditor();
    renderCards();
  }

  async function saveSingleQuestionToDb(idx) {
    if (typeof Auth !== 'undefined' && Auth.can && !Auth.can('bulk_import')) {
      if (typeof showToast === 'function') showToast('You do not have permission to save questions.', true);
      return;
    }
    const q = state.parsedQuestions[idx];
    if (!q) return;

    validateAll(state.parsedQuestions);
    if (!q.isValid) {
      if (typeof showToast === 'function') showToast(`Question #${idx + 1} has validation issues: ${(q.errors || []).join(', ')}`, true);
      return;
    }

    const meta = getMeta();
    const selectedClass = selectedBulkClass(meta);
    if (!selectedClass) {
      if (typeof showToast === 'function') showToast('Select a valid class from the dropdown.', true);
      return;
    }
    const selectedChapter = selectedBulkChapter(meta);
    if (!selectedChapter) {
      if (typeof showToast === 'function') showToast('Select a valid chapter from the dropdown.', true);
      return;
    }
    const payload = {
      subject: q.subject || meta.subject,
      klass: selectedClass,
      chapter: selectedChapter,
      topic: q.concept || q.topic || 'General',
      exams: meta.exams,
      qType: q.qType || 'mcq_single',
      question: q.question,
      optA: q.optA || '',
      optB: q.optB || '',
      optC: q.optC || '',
      optD: q.optD || '',
      assertion: q.assertion || '',
      reason: q.reason || '',
      statement1: q.statement1 || '',
      statement2: q.statement2 || '',
      predefOptions: q.predefOptions || '',
      columnA: q.columnA || [],
      columnB: q.columnB || [],
      matchOptions: q.matchOptions || q.matrixAnswer || {},
      numAnswer: q.numAnswer || q.answer || '',
      correctOption: (q.qType === 'numerical' || q.qType === 'integer')
        ? (q.numAnswer || q.answer || '')
        : (q.answer || q.correctOption || 'A'),
      solutionText: q.solutionText || '',
      difficulty: q.difficulty || meta.defaultDiff,
      source: q.source || '',
      year: q.year || '',
      grandTest: q.grandTest || null,
      previousYear: q.previousYear || null,
    };

    try {
      await apiReq('/api/questions', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      if (typeof showToast === 'function') {
        showToast(`Question #${idx + 1} saved successfully to database!`);
      }
      q.isDuplicate = true;

renderCards();

if (
  typeof window.loadQuestions ===
  'function'
) {

  window.loadQuestions();
}


// Refresh duplicate cache
const duplicateKey = duplicateScopeKey(
  payload.subject,
  payload.klass,
  payload.question
);

if (duplicateKey) {

  state.duplicateMap.set(
    duplicateKey,
    payload
  );
}
    } catch (err) {
      console.error('Save single question error:', err);
      if (typeof showToast === 'function') showToast('Failed to save question: ' + err.message, true);
    }
  }

  function setVal(id, v) {
    const el = document.getElementById(id);
    if (el) el.value = v;
  }
  function gVal(id) {
    const el = document.getElementById(id);
    return el ? el.value.trim() : '';
  }

  async function executeBulkImport() {
    if (typeof Auth !== 'undefined' && Auth.can && !Auth.can('bulk_import')) {
      if (typeof showToast === 'function') showToast('You do not have permission to import questions.', true);
      return;
    }

    // If the textarea was just changed and its debounced reparse has not
    // fired yet, flush it now so we never import stale parsedQuestions.
    if (state.debounceTimer) {
      clearTimeout(state.debounceTimer);
      state.debounceTimer = null;
      runParse();
    }
    await state.duplicateCheckPromise;

    const meta = getMeta();
    const selectedClass = selectedBulkClass(meta);
    if (!selectedClass) {
      if (typeof showToast === 'function') showToast('Select a valid class from the dropdown.', true);
      return;
    }
    const selectedChapter = selectedBulkChapter(meta);
    if (!selectedChapter) {
      if (typeof showToast === 'function') showToast('Select a valid chapter from the dropdown.', true);
      return;
    }
    validateAll(state.parsedQuestions);

    // Identity of a question for resuming a stopped import: the whole
    // question (text, options, columns, answer), not just its stem, because
    // many questions share a stem such as "Match List-I with List-II".
    const savedKeyOf = q => JSON.stringify([
      q.subject || meta.subject, selectedClass, q.qType || '', q.question || '',
      q.optA || '', q.optB || '', q.optC || '', q.optD || '',
      q.assertion || '', q.reason || '', q.statement1 || '', q.statement2 || '',
      q.columnA || [], q.columnB || [], q.answer || '', q.numAnswer || '',
    ]);
    let alreadySavedCount = 0;
    const savedToSkip = new Map(state.partiallySaved);
    const importList = state.parsedQuestions.filter(q => {
      if (q.ignored) return false;
      if (!q.isValid) return false;
      if (q.isDuplicate && q.dupAction === 'skip') return false;
      if (savedToSkip.size) {
        const key = savedKeyOf(q);
        const left = savedToSkip.get(key) || 0;
        if (left > 0) {
          savedToSkip.set(key, left - 1);
          alreadySavedCount++;
          return false;
        }
      }
      return true;
    });

    if (!importList.length) {
      if (typeof showToast === 'function') {
        showToast(alreadySavedCount
          ? 'These questions were already saved by the previous import.'
          : 'No valid questions ready to import.', true);
      }
      return;
    }

    const overwriteList = importList.filter(q => q.dupAction === 'overwrite');
    const missingOverwriteTarget = overwriteList.find(q => !(q.overwriteId || q.existingId));
    if (missingOverwriteTarget) {
      if (typeof showToast === 'function') {
        showToast('Cannot overwrite this question because its original database ID is unavailable. Re-parse the questions and try again.', true);
      }
      return;
    }

    const newQuestionCount = importList.length - overwriteList.length;

    // Grand Test: re-check the automatic name right before saving so two
    // papers never share a GT number, and use it for every question here.
    let grandTestPaperNote = '';
    if (meta.isGrandTest) {
      try {
        // Finishing an import that stopped part-way: keep the same GT name.
        const paper = state.partiallySaved.size && state.partialGrandTestPaper
          ? state.partialGrandTestPaper
          : await fetchGrandTestPaperName(true);
        applyGrandTestPaperName(importList, paper);
        grandTestPaperNote = ` as Grand Test paper ${paper}`;
      } catch (err) {
        if (typeof showToast === 'function') showToast('Could not assign Grand Test paper name: ' + (err?.message || err), true);
        return;
      }
    }

    // Whole-paper duplicate: ask before saving a second copy of the paper.
    if (meta.isPaperSet && state.paperDuplicate && state.paperDuplicate.full) {
      const dup = state.paperDuplicate.full;
      const dupName = [dup.paper, dup.year, dup.session].filter(Boolean).join(' ');
      if (!confirm(`This paper is already saved as ${dupName}: all ${state.paperDuplicate.total} question(s) match.\n\nImport it again as a separate copy?`)) return;
    }

    if (!confirm(`Update ${overwriteList.length} existing question(s) and import ${newQuestionCount} new question(s)${grandTestPaperNote}?`)) return;

    const btn = document.getElementById('bqImportBtn') || document.getElementById('bulkImportBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Importing...';
    }

    const payload = importList.map(q => ({
      subject: q.subject || meta.subject,
      klass: selectedClass,
      chapter: selectedChapter,
      topic: q.concept || q.topic || 'General',
      exams: meta.exams,
      qType: q.qType || 'mcq_single',
      question: q.question,
      optA: q.optA || '',
      optB: q.optB || '',
      optC: q.optC || '',
      optD: q.optD || '',
      assertion: q.assertion || '',
      reason: q.reason || '',
      statement1: q.statement1 || '',
      statement2: q.statement2 || '',
      predefOptions: q.predefOptions || '',
      columnA: q.columnA || [],
      columnB: q.columnB || [],
      matchOptions: q.matchOptions || q.matrixAnswer || {},
      numAnswer: q.numAnswer || q.answer || '',
      correctOption: (q.qType === 'numerical' || q.qType === 'integer')
        ? (q.numAnswer || q.answer || '')
        : q.answer,
      solutionText: q.solutionText || '',
      difficulty: q.difficulty || meta.defaultDiff,
      source: q.source || '',
      year: q.year || '',
      grandTest: q.grandTest || null,
      previousYear: q.previousYear || null,
    }));

    const payloadEntries = importList.map((q, index) => ({
      q,
      payload: payload[index],
    }));

    const overwritePayloads = payloadEntries
      .filter(({ q }) => q.dupAction === 'overwrite')
      .map(({ q, payload: updatePayload }) => ({
        targetId: q.overwriteId || q.existingId,
        payload: updatePayload,
      }));

    const createEntries = payloadEntries
      .filter(({ q }) => q.dupAction !== 'overwrite');
    const createPayload = createEntries.map(({ payload: createItem }) => createItem);

    try {
      let updatedCount = 0;
      const updatedRows = [];

      for (const item of overwritePayloads) {
        const updatedRow = await apiReq('/api/questions/' + encodeURIComponent(item.targetId), {
          method: 'PUT',
          body: JSON.stringify(item.payload),
        });
        if (updatedRow && updatedRow.id) {
          updatedRows.push(updatedRow);
        }
        updatedCount += 1;
      }

      let res = { count: 0, duplicateCount: 0, data: [] };

      // Large imports (added): save in batches of 50 so each request stays
      // small and quick, with progress on the button.
      const IMPORT_BATCH_SIZE = 50;
      for (let start = 0; start < createPayload.length; start += IMPORT_BATCH_SIZE) {
        const end = Math.min(start + IMPORT_BATCH_SIZE, createPayload.length);
        if (btn) btn.textContent = `Importing ${end} / ${createPayload.length}…`;
        let part;
        try {
          part = await apiReq('/api/questions/batch', {
            method: 'POST',
            body: JSON.stringify(createPayload.slice(start, end)),
          });
        } catch (batchError) {
          batchError.savedCount = start;
          batchError.totalCount = createPayload.length;
          throw batchError;
        }
        res.count += Number(part?.count || 0);
        res.duplicateCount += Number(part?.duplicateCount || 0);
        if (Array.isArray(part?.data)) res.data.push(...part.data);
        createEntries.slice(start, end).forEach(({ q }) => {
          const key = savedKeyOf(q);
          state.partiallySaved.set(key, (state.partiallySaved.get(key) || 0) + 1);
        });
        if (meta.isGrandTest && importList[0]) state.partialGrandTestPaper = importList[0].source || state.partialGrandTestPaper;
      }
      // Everything saved: nothing left to resume.
      state.partiallySaved.clear();
      state.partialGrandTestPaper = '';

      if (typeof showToast === 'function') {
        const importedCount = Number(res.count || 0);
        const duplicateCount = Number(res.duplicateCount || 0);
        const parts = [];

        if (updatedCount > 0) {
          parts.push(`Updated ${updatedCount} existing question(s).`);
        }
        if (importedCount > 0) {
          parts.push(`Imported ${importedCount} new question(s).`);
        }
        if (duplicateCount > 0) {
          parts.push(`${duplicateCount} duplicate question(s) skipped.`);
        }

        showToast(parts.join(' ') || 'No database changes were required.');
      }


// ==========================================
// IMPORTANT:
// REFRESH DUPLICATE DATABASE CACHE
// ==========================================

const savedRows = [
  ...updatedRows,
  ...(Array.isArray(res.data) ? res.data : [])
];

for (const item of savedRows) {
  const key = duplicateScopeKey(
    item.subject,
    item.klass,
    item.question
  );

  if (key && item.id) {
    state.duplicateMap.set(
      key,
      item
    );
  }
}


// The next Grand Test paper gets a fresh GT number.
if (meta.isGrandTest) {
  state.autoGrandTestPaper = '';
}

// Clear textarea only AFTER cache refresh
const ta =
  document.getElementById(
    'bqTextarea'
  ) ||
  document.getElementById(
    'bulkEditorTextarea'
  );

if (ta) {

  ta.value = '';

  localStorage.removeItem(
    draftKey()
  );

  runParse();
}
    } catch (err) {

  const message =
    String(err?.message || err || '');


  // All submitted questions already exist
  if (
    message
      .toLowerCase()
      .includes(
        'all questions are duplicates'
      )
  ) {

    if (
      typeof showToast ===
      'function'
    ) {

      showToast(
        'All questions already exist. No new questions were imported.'
      );
    }


   


    // Re-check pasted questions
    runParse();

    return;
  }


  // Actual import error
  console.error(
    'Bulk Import error:',
    err
  );


  if (
    typeof showToast ===
    'function'
  ) {
    // Stopped part-way through a large import (added).
    if (err && err.savedCount > 0) {
      showToast(
        `Import stopped after saving ${err.savedCount} of ${err.totalCount} question(s): ${message}. ` +
        'Click Import again to save the rest - the saved ones will be skipped.',
        true
      );
    } else {
      showToast(
        'Import failed: ' +
        message,
        true
      );
    }
  }
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '⚡ Import All Validated Questions';
      }
    }
  }

 async function fetchExistingQuestions() {

  try {

    const allQuestions = [];

    let offset = 0;
    const limit = 1000;

    while (true) {

      const res =
        await apiReq(
          `/api/questions?offset=${offset}&limit=${limit}`
        );

      const page =
        Array.isArray(res)
          ? res
          : [];

      console.log(
        '[BULK] DB page:',
        offset,
        page.length
      );

      allQuestions.push(
        ...page
      );

      if (
        page.length <
        limit
      ) {
        break;
      }

      offset += limit;
    }

    state.existingQuestions =
      allQuestions;
     rebuildDuplicateMap();

    console.log(
      '[BULK] Total database questions:',
      allQuestions.length
    );

  } catch (error) {

    console.error(
      '[BULK] Failed loading DB questions:',
      error
    );

    state.existingQuestions = [];
  }
}

  function init() {
    if (state.initialized) return;
    state.initialized = true;
    initEditor();

    const searchInput = document.getElementById('bqFilterSearch') || document.getElementById('bulkSearchInput');
    const typeFilter = document.getElementById('bqFilterType');
    const diffFilter = document.getElementById('bqFilterDiff') || document.getElementById('bulkFilterDiff');
    const statusFilter = document.getElementById('bqFilterStatus') || document.getElementById('bulkFilterStatus');
    const dupFilter = document.getElementById('bqFilterDup') || document.getElementById('bulkFilterDup');
    const conceptFilter = document.getElementById('bqFilterConcept') || document.getElementById('bulkFilterConcept');
    const chapterSelect = document.getElementById('bqMetaChapter');
    const classSelect = document.getElementById('bqMetaClass');

    if (searchInput) searchInput.addEventListener('input', (e) => { state.filterSearch = e.target.value; renderCards(); });
    if (typeFilter) typeFilter.addEventListener('change', (e) => { state.filterType = e.target.value; renderCards(); });
    if (diffFilter) diffFilter.addEventListener('change', (e) => { state.filterDiff = e.target.value; renderCards(); });
    if (statusFilter) statusFilter.addEventListener('change', (e) => { state.filterStatus = e.target.value; renderCards(); });
    if (dupFilter) dupFilter.addEventListener('change', (e) => { state.filterDup = e.target.value; renderCards(); });
    if (conceptFilter) conceptFilter.addEventListener('change', (e) => { state.filterSearch = e.target.value; renderCards(); });
    if (chapterSelect) chapterSelect.addEventListener('change', runParse);
    if (classSelect) classSelect.addEventListener('change', runParse);
    const editTypeSelect = document.getElementById('bqEditQType');
    if (editTypeSelect) editTypeSelect.addEventListener('change', onEditTypeChange);
  }

  const _global = typeof window !== 'undefined' ? window : globalThis;
  _global.ParserRegistry = ParserRegistry;
  _global.BaseQuestionParser = BaseQuestionParser;
  _global.parseText = parseText;
  _global.validateAll = validateAll;

  _global.BulkModule = {
    init,
    setImportMode,
    runParse,
    openCardEditor,
    closeCardEditor,
    saveCardEditor,
    addMatchEditRow: side => addMatchEditRow(side, ''),
    // Image uploads in the edit popup: begin returns the open popup's id, and
    // end says whether that same popup is still open.
    beginEditImage: () => {
      state.pendingEditImages++;
      return state.editSession;
    },
    endEditImage: session => {
      if (session !== state.editSession) return false;
      state.pendingEditImages = Math.max(0, state.pendingEditImages - 1);
      return true;
    },
    clearEditor,
    restoreSample,
    toggleWordWrap,
    undoHistory,
    redoHistory,
    executeBulkImport,
    exportQuestions: () => {},
    // Subject/class picked on the bulk import page (used for images pasted
    // into the main import box, where no question card is open).
    getImportImageMeta: () => {
      const meta = getMeta();
      return { subject: meta.subject || '', klass: meta.isPaperSet ? 'Full Syllabus' : (meta.klass || '') };
    },
    getEditingQuestionMeta: () => {
      const q = state.parsedQuestions[state.editingIndex];
      return q
        ? { subject: q.subject || '', klass: q.klass || '' }
        : null;
    },
    toggleCardCollapse: (idx) => {
      if (state.parsedQuestions[idx]) {
        state.parsedQuestions[idx].collapsed = !state.parsedQuestions[idx].collapsed;
        renderCards();
      }
    },
    toggleIgnore: (idx) => {
      if (state.parsedQuestions[idx]) {
        state.parsedQuestions[idx].ignored = !state.parsedQuestions[idx].ignored;
        updateStats();
        renderCards();
      }
    },
    deleteCard: (idx) => {
      state.parsedQuestions.splice(idx, 1);
      renderCards();
      updateStats();
    },
  };
})();
