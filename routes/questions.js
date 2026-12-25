'use strict';
const express  = require('express');
const supabase = require('../lib/supabase');
const supabaseControl = require('../lib/supabase-control');
const supabasePhysics11 = require('../lib/supabase-physics-11');
const supabasePhysics12 = require('../lib/supabase-physics-12');
const supabaseChemistry11 = require('../lib/supabase-chemistry-11');
const supabaseChemistry12 = require('../lib/supabase-chemistry-12');
const supabaseBiology11 = require('../lib/supabase-biology-11');
const supabaseBiology12 = require('../lib/supabase-biology-12');
const supabaseMathematics11 = require('../lib/supabase-mathematics-11');
const supabaseMathematics12 = require('../lib/supabase-mathematics-12');
const { requireAuth, requireRole } = require('../middleware/auth');
const { writeAuditLog } = require('../lib/audit');
const { toLogicalUser } = require('../lib/user-role');

const router = express.Router();

// Any write may add/rename/remove a Grand Test or Previous Year paper, so the
// small Paper dropdown cache is dropped (added; other caches are unchanged).
router.use((req, res, next) => {
  if (req.method !== 'GET') paperFacetCache.clear();
  next();
});

// â”€â”€ field map: API camelCase â†” DB snake_case â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const fieldMap = {
  subject:       'subject',
  klass:         'klass',
  chapter:       'chapter',
  topic:         'topic',
  exams:         'exams',
  qType:         'q_type',
  question:      'question',
  optA:          'opt_a',
  optB:          'opt_b',
  optC:          'opt_c',
  optD:          'opt_d',
  assertion:     'assertion',
  reason:        'reason',
  statement1:    'statement1',
  statement2:    'statement2',
  predefOptions: 'predef_options',
  columnA:       'column_a',
  columnB:       'column_b',
  matchOptions:  'match_options',
  numAnswer:     'num_answer',
  correctOption: 'correct_option',
  solutionText:  'solution_text',
  difficulty:    'difficulty',
  marks:         'marks',
  negMarks:      'neg_marks',
  language:      'language',
  source:        'source',
  author:        'author',
  referenceBook: 'reference_book',
  status:        'status',
  tags:          'tags',
  year:          'year',
  attemptLevel:  'attempt_level',
  board:         'board',
};

const DB_QTYPE_MAP = {
  mcq_single:          'mcq_single',
  mcq_multiple:        'mcq_single',
  // Older databases reject statement_based. It is stored as mcq_single and
  // restored to statement_based from an internal solution metadata marker.
  statement_based:     'mcq_single',
  assertion_reason:    'assertion_reason',
  match:               'mcq_single',
  matrix:              'mcq_single',
  numerical:           'numerical',
  integer:             'numerical',
  true_false:          'mcq_single',
  diagram:             'diagram_based',
  diagram_based:       'diagram_based',
  case_study:          'mcq_single',
  paragraph:           'mcq_single',
  comprehension:       'mcq_single',
  table:               'mcq_single',
  graph:               'mcq_single',
  sequence:            'mcq_single',
  reasoning:           'mcq_single',
  data_interpretation: 'mcq_single',
  fill_blank:          'numerical',
  multi_part:          'mcq_single',
};

const isValidUuid = (str) => typeof str === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str);

const DUPLICATE_CACHE_TTL_MS = 5 * 60 * 1000;
let duplicateQuestionCache = { loadedAt: 0, total: -1, entries: new Map() };
let duplicateQuestionCacheLoad = null;

function normalizeDuplicateQuestion(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, '')
    .replace(/[â€œâ€"'â€˜â€™]/g, '')
    .replace(/[â€“â€”âˆ’-]/g, '')
    .replace(/\$\$/g, '')
    .replace(/\$/g, '')
    .replace(/\\\(/g, '')
    .replace(/\\\)/g, '')
    .replace(/\\\[/g, '')
    .replace(/\\\]/g, '')
    .replace(/\\[,;!]/g, '')
    .replace(/\\qquad|\\quad/g, '')
    .replace(/^(?:question|q)?\s*\d+\s*[.):\-]*/i, '')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .trim();
}

function duplicateScopeKey(subject, klass, question) {
  const normalizedQuestion = normalizeDuplicateQuestion(question);
  if (!normalizedQuestion) return '';
  return [subject, klass]
    .map(value => String(value || '').trim().toLowerCase())
    .concat(normalizedQuestion)
    .join('\u0000');
}

async function loadDuplicateQuestionCache(forceRefresh = false) {
  const [
    sourceCountResult,
    grandTestCountResult,
    physics11CountResult,
    physics12CountResult,
    chemistry11CountResult,
    chemistry12CountResult,
    biology11CountResult,
    biology12CountResult,
    mathematics11CountResult,
    mathematics12CountResult
  ] = await Promise.all([
    supabase.from('questions').select('id', { count: 'exact', head: true }),
    supabaseControl.from('questions').select('id', { count: 'exact', head: true }),
    supabasePhysics11.from('questions').select('id', { count: 'exact', head: true }),
    supabasePhysics12.from('questions').select('id', { count: 'exact', head: true }),
    supabaseChemistry11.from('questions').select('id', { count: 'exact', head: true }),
    supabaseChemistry12.from('questions').select('id', { count: 'exact', head: true }),
    supabaseBiology11.from('questions').select('id', { count: 'exact', head: true }),
    supabaseBiology12.from('questions').select('id', { count: 'exact', head: true }),
    supabaseMathematics11.from('questions').select('id', { count: 'exact', head: true }),
    supabaseMathematics12.from('questions').select('id', { count: 'exact', head: true }),
  ]);

  if (sourceCountResult.error) throw sourceCountResult.error;
  if (grandTestCountResult.error) throw grandTestCountResult.error;
  if (physics11CountResult.error) throw physics11CountResult.error;
  if (physics12CountResult.error) throw physics12CountResult.error;
  if (chemistry11CountResult.error) throw chemistry11CountResult.error;
  if (chemistry12CountResult.error) throw chemistry12CountResult.error;
  if (biology11CountResult.error) throw biology11CountResult.error;
  if (biology12CountResult.error) throw biology12CountResult.error;
  if (mathematics11CountResult.error) throw mathematics11CountResult.error;
  if (mathematics12CountResult.error) throw mathematics12CountResult.error;

  const total =
    (Number(sourceCountResult.count) || 0) +
    (Number(grandTestCountResult.count) || 0) +
    (Number(physics11CountResult.count) || 0) +
    (Number(physics12CountResult.count) || 0) +
    (Number(chemistry11CountResult.count) || 0) +
    (Number(chemistry12CountResult.count) || 0) +
    (Number(biology11CountResult.count) || 0) +
    (Number(biology12CountResult.count) || 0) +
    (Number(mathematics11CountResult.count) || 0) +
    (Number(mathematics12CountResult.count) || 0);

  const cacheIsFresh = duplicateQuestionCache.loadedAt > 0
    && duplicateQuestionCache.total === total
    && Date.now() - duplicateQuestionCache.loadedAt < DUPLICATE_CACHE_TTL_MS;

  if (!forceRefresh && cacheIsFresh) return duplicateQuestionCache.entries;
  if (duplicateQuestionCacheLoad) return duplicateQuestionCacheLoad;

  duplicateQuestionCacheLoad = (async () => {
    const entries = new Map();
    const pageSize = 1000;

    const sources = [
      { client: supabase, skipMigratedShards: true },
      { client: supabaseControl, skipMigratedShards: false },
      { client: supabasePhysics11, skipMigratedShards: false },
      { client: supabasePhysics12, skipMigratedShards: false },
      { client: supabaseChemistry11, skipMigratedShards: false },
      { client: supabaseChemistry12, skipMigratedShards: false },
      { client: supabaseBiology11, skipMigratedShards: false },
      { client: supabaseBiology12, skipMigratedShards: false },
      { client: supabaseMathematics11, skipMigratedShards: false },
      { client: supabaseMathematics12, skipMigratedShards: false },
    ];

    for (const source of sources) {
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await source.client
          .from('questions')
          .select('id, subject, klass, question')
          .order('id', { ascending: true })
          .range(offset, offset + pageSize - 1);

        if (error) throw error;

        for (const row of (data || [])) {
          if (source.skipMigratedShards && isMigratedQuestionShard(row.subject, row.klass)) continue;

          const key = duplicateScopeKey(row.subject, row.klass, row.question);
          if (key && !entries.has(key)) {
            entries.set(key, {
              id: row.id,
              subject: row.subject,
              klass: row.klass,
              key,
            });
          }
        }

        if (!data || data.length < pageSize) break;
      }
    }

    duplicateQuestionCache = {
      loadedAt: Date.now(),
      total,
      entries,
    };

    return duplicateQuestionCache.entries;
  })();

  try {
    return await duplicateQuestionCacheLoad;
  } finally {
    duplicateQuestionCacheLoad = null;
  }
}
function rememberDuplicateQuestions(rows) {
  const insertedRows = (rows || []).filter(row => row && row.id);
  for (const row of insertedRows) {
    const key = duplicateScopeKey(row.subject, row.klass, row.question);
    if (key) {
      duplicateQuestionCache.entries.set(key, {
        id: row.id,
        subject: row.subject,
        klass: row.klass,
        key
      });
    }
  }
  if (duplicateQuestionCache.loadedAt > 0 && duplicateQuestionCache.total >= 0) {
    duplicateQuestionCache.total += insertedRows.length;
    duplicateQuestionCache.loadedAt = Date.now();
  }
}

const CORE_FIELDS = [
  'subject', 'klass', 'chapter', 'topic', 'exams', 'q_type',
  'question', 'opt_a', 'opt_b', 'opt_c', 'opt_d', 'assertion', 'reason',
  'statement1', 'statement2',
  'predef_options', 'column_a', 'column_b', 'match_options',
  'num_answer', 'correct_option', 'solution_text',
  'difficulty', 'marks', 'neg_marks', 'language', 'source', 'author', 'reference_book', 'year',
  'created_by', 'created_by_name', 'updated_by', 'updated_by_name'
];

const BASIC_LEGACY_FIELDS = [
  'subject', 'klass', 'chapter', 'topic', 'exams', 'q_type',
  'question', 'opt_a', 'opt_b', 'opt_c', 'opt_d',
  'correct_option', 'solution_text',
  'created_by', 'created_by_name', 'updated_by', 'updated_by_name'
];

const GRAND_TEST_LEGACY_FIELDS = [
  ...BASIC_LEGACY_FIELDS,
  'source', 'year'
];

function legacyFieldsFor(record) {
  return record?.source || record?.year
    ? GRAND_TEST_LEGACY_FIELDS
    : BASIC_LEGACY_FIELDS;
}

// The original production table has no difficulty column. Keep the value in
// solution_text using an internal marker, then remove it again in API output.
// This preserves Easy/Medium/Hard without requiring access to Supabase.
const LEGACY_META_LINE_RE = /(?:^|\r?\n)\[QBP_(?:DIFFICULTY|TYPE|DATA):[^\]\r\n]*\]/gi;
const DIFFICULTY_MARKER_RE = /\[QBP_DIFFICULTY:(Easy|Medium|Hard)\]/i;
const TYPE_MARKER_RE = /\[QBP_TYPE:(statement_based|match|true_false)\]/i;
const DATA_MARKER_RE = /\[QBP_DATA:([A-Za-z0-9+/=]*)\]/i;

function stripLegacyMetadata(solutionText) {
  return String(solutionText || '').replace(LEGACY_META_LINE_RE, '').trimEnd();
}

function encodeMarkerText(value) {
  return Buffer.from(String(value || ''), 'utf8').toString('base64');
}

function decodeMarkerText(value) {
  try {
    return Buffer.from(String(value || ''), 'base64').toString('utf8');
  } catch (_) {
    return '';
  }
}

function storeLegacyMetadata(solutionText, difficulty, questionType, specialData) {
  const cleanSolution = stripLegacyMetadata(solutionText);
  const normalized = /^(easy|medium|hard)$/i.test(String(difficulty || ''))
    ? String(difficulty).charAt(0).toUpperCase() + String(difficulty).slice(1).toLowerCase()
    : 'Medium';
  const markers = [];
  const normalizedType = String(questionType || '').toLowerCase();
  if (['statement_based', 'match', 'true_false'].includes(normalizedType)) {
    markers.push(`[QBP_TYPE:${normalizedType}]`);
    markers.push(`[QBP_DATA:${encodeMarkerText(JSON.stringify(specialData || {}))}]`);
  } else if (specialData?.grandTest || specialData?.previousYear) {
    markers.push(`[QBP_DATA:${encodeMarkerText(JSON.stringify(specialData))}]`);
  }
  markers.push(`[QBP_DIFFICULTY:${normalized}]`);
  return `${cleanSolution}${cleanSolution ? '\n' : ''}${markers.join('\n')}`;
}

function readLegacyDifficulty(solutionText) {
  const match = String(solutionText || '').match(DIFFICULTY_MARKER_RE);
  if (!match) return null;
  return match[1].charAt(0).toUpperCase() + match[1].slice(1).toLowerCase();
}

function readLegacyQuestionType(solutionText) {
  const match = String(solutionText || '').match(TYPE_MARKER_RE);
  return match ? match[1].toLowerCase() : null;
}

function readLegacyData(solutionText) {
  const match = String(solutionText || '').match(DATA_MARKER_RE);
  if (!match) return {};
  try {
    return JSON.parse(decodeMarkerText(match[1])) || {};
  } catch (_) {
    return {};
  }
}

function extractStatementPair(questionText) {
  const text = String(questionText || '').replace(/\r\n?/g, '\n').trim();
  if (!text) return { statement1: '', statement2: '' };
  const first = text.match(
    /(?:^|\n)\s*@?Statement\s*[-–—]?\s*\(?\s*(?:I|1|A)\s*\)?\s*[:.\-)–—]?\s*([\s\S]*?)(?=\n\s*@?Statement\s*[-–—]?\s*\(?\s*(?:II|2|B)\s*\)?)/i
  );
  const second = text.match(
    /(?:^|\n)\s*@?Statement\s*[-–—]?\s*\(?\s*(?:II|2|B)\s*\)?\s*[:.\-)–—]?\s*([\s\S]*?)(?=\n\s*(?:\(?[A-D]\)?\s*[).:\-]|(?:Ans|Answer|Solution|Explanation)\s*[:.\-])|$)/i
  );
  return {
    statement1: first ? first[1].trim() : '',
    statement2: second ? second[1].trim() : ''
  };
}

// Older bulk imports sometimes stored all Column B values in one array item,
// for example: "(i) Fucus (ii) Chlorella (iii) Gelidium (iv) Polysiphonia".
// Expand that legacy value into separate rows whenever it is read or saved.
function normalizeColumnBRows(values) {
  const source = Array.isArray(values) ? values : (values ? [values] : []);
  const markerSource = '(?:x|ix|viii|vii|vi|v|iv|iii|ii|i|[P-Y]|10|[1-9])';
  const markerGlobal = new RegExp(`(?:\\(${markerSource}\\)|${markerSource}[.:\\-])\\s+`, 'gi');
  const splitBeforeMarker = new RegExp(`(?=\\s*(?:\\(${markerSource}\\)|${markerSource}[.:\\-])\\s+)`, 'gi');
  const removeMarker = new RegExp(`^\\s*(?:\\(${markerSource}\\)|${markerSource}[.:\\-])\\s*`, 'i');

  return source.flatMap(value => {
    const text = String(value || '').trim();
    if (!text) return [];
    const markers = text.match(markerGlobal) || [];
    if (markers.length < 2) return [text];
    return text
      .split(splitBeforeMarker)
      .map(part => part.replace(removeMarker, '').trim())
      .filter(Boolean);
  });
}

function sanitizeRecord(record, fieldList) {
  const clean = {};
  for (const key of fieldList) {
    if (Object.prototype.hasOwnProperty.call(record, key) && record[key] !== undefined && record[key] !== null) {
      clean[key] = record[key];
    }
  }
  return clean;
}

function normalizeQType(qType) {
  if (!qType) return 'mcq_single';
  return DB_QTYPE_MAP[qType.toLowerCase()] || 'mcq_single';
}

function canonicalSubject(subject) {
  const value = String(subject || '').trim();
  const known = {
    physics: 'Physics',
    chemistry: 'Chemistry',
    biology: 'Biology',
    mathematics: 'Mathematics',
    maths: 'Mathematics',
    all: 'All',
  };
  return known[value.toLowerCase()] || value;
}

function normalizedQuestionClass(klass) {
  return String(klass || '')
    .replace(/^class\s*/i, '')
    .trim();
}

function isPhysics11(subject, klass) {
  return canonicalSubject(subject) === 'Physics'
    && normalizedQuestionClass(klass) === '11';
}

function isPhysics12(subject, klass) {
  return canonicalSubject(subject) === 'Physics'
    && normalizedQuestionClass(klass) === '12';
}

function isChemistry11(subject, klass) {
  return canonicalSubject(subject) === 'Chemistry'
    && normalizedQuestionClass(klass) === '11';
}

function isChemistry12(subject, klass) {
  return canonicalSubject(subject) === 'Chemistry'
    && normalizedQuestionClass(klass) === '12';
}

function isBiology11(subject, klass) {
  return canonicalSubject(subject) === 'Biology'
    && normalizedQuestionClass(klass) === '11';
}

function isBiology12(subject, klass) {
  return canonicalSubject(subject) === 'Biology'
    && normalizedQuestionClass(klass) === '12';
}

function isMathematics11(subject, klass) {
  return canonicalSubject(subject) === 'Mathematics'
    && normalizedQuestionClass(klass) === '11';
}

function isMathematics12(subject, klass) {
  return canonicalSubject(subject) === 'Mathematics'
    && normalizedQuestionClass(klass) === '12';
}

function isMigratedQuestionShard(subject, klass) {
  return isPhysics11(subject, klass)
    || isPhysics12(subject, klass)
    || isChemistry11(subject, klass)
    || isChemistry12(subject, klass)
    || isBiology11(subject, klass)
    || isBiology12(subject, klass)
    || isMathematics11(subject, klass)
    || isMathematics12(subject, klass);
}

function isGrandTestKlass(klass) {
  return String(klass || '')
    .replace(/^class\\s*/i, '')
    .trim()
    .toLowerCase() === 'full syllabus';
}
function questionClientFor(subject, klass) {
  if (isGrandTestKlass(klass)) return supabaseControl;
  if (isPhysics11(subject, klass)) return supabasePhysics11;
  if (isPhysics12(subject, klass)) return supabasePhysics12;
  if (isChemistry11(subject, klass)) return supabaseChemistry11;
  if (isChemistry12(subject, klass)) return supabaseChemistry12;
  if (isBiology11(subject, klass)) return supabaseBiology11;
  if (isBiology12(subject, klass)) return supabaseBiology12;
  if (isMathematics11(subject, klass)) return supabaseMathematics11;
  if (isMathematics12(subject, klass)) return supabaseMathematics12;
  return supabase;
}

function questionReadSourcesFor(subject, klass) {
  const normalizedSubject = canonicalSubject(subject);
  const normalizedClass = normalizedQuestionClass(klass);
  const subjectClients = {
    Physics: { 11: supabasePhysics11, 12: supabasePhysics12 },
    Chemistry: { 11: supabaseChemistry11, 12: supabaseChemistry12 },
    Biology: { 11: supabaseBiology11, 12: supabaseBiology12 },
    Mathematics: { 11: supabaseMathematics11, 12: supabaseMathematics12 },
  };

  if (normalizedClass.toLowerCase() === 'full syllabus') {
    return [supabaseControl];
  }

  if (subjectClients[normalizedSubject]) {
    if (normalizedClass === '11' || normalizedClass === '12') {
      return [subjectClients[normalizedSubject][normalizedClass]];
    }
    return [
      subjectClients[normalizedSubject][11],
      subjectClients[normalizedSubject][12],
      supabaseControl,
    ];
  }

  if (normalizedClass === '11') {
    return [
      supabasePhysics11,
      supabaseChemistry11,
      supabaseBiology11,
      supabaseMathematics11,
    ];
  }

  if (normalizedClass === '12') {
    return [
      supabasePhysics12,
      supabaseChemistry12,
      supabaseBiology12,
      supabaseMathematics12,
    ];
  }

  return [
    supabaseControl,
    supabasePhysics11,
    supabasePhysics12,
    supabaseChemistry11,
    supabaseChemistry12,
    supabaseBiology11,
    supabaseBiology12,
    supabaseMathematics11,
    supabaseMathematics12,
  ];
}

function questionShardName(subject, klass) {
  const normalizedSubject = canonicalSubject(subject)
    .toLowerCase()
    .replace(/\s+/g, '-');

  const normalizedClass = String(klass || '')
    .replace(/^class\s*/i, '')
    .trim();

  if (normalizedClass.toLowerCase() === 'full syllabus') return 'qbp-grand-test';

  const knownSubjects = new Set([
    'physics',
    'chemistry',
    'mathematics',
    'biology'
  ]);

  if (
    !knownSubjects.has(normalizedSubject) ||
    !['11', '12'].includes(normalizedClass)
  ) {
    return 'unmapped';
  }

  return `qbp-${normalizedSubject}-${normalizedClass}`;
}

async function recordQuestionActivity(rows) {
  const activityRows = (rows || [])
    .filter(row => row && row.id)
    .map(row => ({
      question_id: row.id,
      user_id: isValidUuid(row.created_by)
        ? row.created_by
        : null,
      user_name: row.created_by_name || '',
      subject: canonicalSubject(row.subject),
      klass: String(row.klass || '')
        .replace(/^class\s*/i, '')
        .trim(),
      shard: questionShardName(row.subject, row.klass),
      created_at: row.created_at || new Date().toISOString(),
    }));

  if (!activityRows.length) return;

  const { error } = await supabaseControl
    .from('question_activity')
    .upsert(
      activityRows,
      {
        onConflict: 'shard,question_id',
        ignoreDuplicates: true,
      }
    );

  if (error) {
    throw error;
  }
}

async function findQuestionById(id) {
  const sourceResult = await supabase
    .from('questions')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (sourceResult.error) {
    return { data: null, error: sourceResult.error, client: supabase };
  }

  if (
    sourceResult.data &&
    !isMigratedQuestionShard(
      sourceResult.data.subject,
      sourceResult.data.klass
    )
  ) {
    return { data: sourceResult.data, error: null, client: supabase };
  }

  if (sourceResult.data) {
    const shardClient = questionClientFor(
      sourceResult.data.subject,
      sourceResult.data.klass
    );

    const shardResult = await shardClient
      .from('questions')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    return {
      data: shardResult.data || null,
      error: shardResult.error || null,
      client: shardClient,
    };
  }

  for (const shardClient of [
    supabaseControl,
    supabasePhysics11,
    supabasePhysics12,
    supabaseChemistry11,
    supabaseChemistry12,
    supabaseBiology11,
    supabaseBiology12,
    supabaseMathematics11,
    supabaseMathematics12
  ]) {
    const shardResult = await shardClient
      .from('questions')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (shardResult.error) {
      return {
        data: null,
        error: shardResult.error,
        client: shardClient,
      };
    }

    if (shardResult.data) {
      return {
        data: shardResult.data,
        error: null,
        client: shardClient,
      };
    }
  }

  return { data: null, error: null, client: supabasePhysics12 };
}

const EXAMS_BY_SUBJECT = Object.freeze({
  Mathematics: ['JEE', 'KCET'],
  Biology: ['NEET', 'KCET'],
});

const COMBINED_EXAM_SUBJECTS = new Set(['Physics', 'Chemistry']);

function allowedExamsForSubject(subject) {
  return EXAMS_BY_SUBJECT[canonicalSubject(subject)] || ['NEET', 'JEE', 'KCET'];
}

function allowedStoredExamsForSubject(subject) {
  const canonical = canonicalSubject(subject);
  const allowed = allowedExamsForSubject(canonical);
  return COMBINED_EXAM_SUBJECTS.has(canonical)
    ? [...allowed, 'NEET/JEE']
    : allowed;
}

function defaultExamForSubject(subject) {
  return allowedExamsForSubject(subject)[0];
}

function validateSubjectExams(record) {
  const subject = canonicalSubject(record?.subject);
  const exams = Array.isArray(record?.exams)
    ? record.exams.map(value => String(value || '').trim()).filter(Boolean)
    : [];
  const allowed = allowedStoredExamsForSubject(subject);
  const invalid = exams.filter(exam => !allowed.includes(exam));

  if (invalid.length) {
    return `${subject} questions can be assigned only to ${allowed.join(' or ')}. Remove: ${invalid.join(', ')}.`;
  }
  return '';
}

async function getEffectiveUser(sessionUser) {
  const columns = 'id, name, email, role, subject, status';

  if (sessionUser?.userId) {
    const byId = await supabaseControl
      .from('users')
      .select(columns)
      .eq('id', sessionUser.userId)
      .maybeSingle();
    if (byId.data) return toLogicalUser(byId.data);
  }

  const email = String(sessionUser?.email || '').trim().toLowerCase();
  if (email) {
    const byEmail = await supabaseControl
      .from('users')
      .select(columns)
      .eq('email', email)
      .maybeSingle();
    if (byEmail.data) return toLogicalUser(byEmail.data);
  }

  return sessionUser || {};
}

function hasSubjectAccess(user, subject) {
  const role = (user?.role || '').toLowerCase();
  const assignedSubject = canonicalSubject(user?.subject || 'All');
  // Admins have full access. Every other role, including Editor, follows the
  // subject assigned in User Management.
  if (role === 'admin' || assignedSubject === 'All') return true;
  return canonicalSubject(subject) === assignedSubject;
}

function toDatabase(input) {
  const out = Object.entries(fieldMap).reduce((acc, [apiField, dbField]) => {
    if (Object.prototype.hasOwnProperty.call(input, apiField)) {
      acc[dbField] = input[apiField];
    }
    return acc;
  }, {});

  // Normalize q_type to match database check constraint
  out.q_type = normalizeQType(input.qType || input.q_type);

  // Fallbacks for required non-null fields
  if (!out.subject) out.subject = 'General';
  if (!out.klass)   out.klass   = '11';
  if (!out.chapter) out.chapter = 'General';
  if (!out.topic)   out.topic   = 'General';
  if (!out.exams || !Array.isArray(out.exams) || out.exams.length === 0) {
    out.exams = [defaultExamForSubject(out.subject)];
  }

  // Fallback for correct_option if missing
  if (!out.correct_option && input.answer) {
    out.correct_option = input.answer;
  }

  // Fallback for num_answer if missing in payload
  if ((!out.num_answer || out.num_answer === '') && input.answer && (out.q_type === 'numerical' || out.q_type === 'integer')) {
    out.num_answer = input.answer;
  }

  // Keep the numerical answer in the legacy correct_option column as well.
  // Older deployed databases may not yet have num_answer, and the insert
  // fallback strips unsupported extended columns.
  if (out.q_type === 'numerical' && out.num_answer && !out.correct_option) {
    out.correct_option = out.num_answer;
  }

  // Fallback for assertion and reason if missing in payload but present in question text
  if (out.q_type === 'assertion_reason') {
    if (!out.assertion && (input.question || '')) {
      const aM = input.question.match(/Assertion\s*(?:\(A\))?\s*[:\.]?\s*([^\n]+(?:\n(?!Reason)[^\n]+)*)/i);
      if (aM) out.assertion = aM[1].trim();
    }
    if (!out.reason && (input.question || '')) {
      const rM = input.question.match(/Reason\s*(?:\(R\))?\s*[:\.]?\s*([^\n]+)+/i);
      if (rM) out.reason = rM[1].trim();
    }
  }

  // Always use the backward-compatible storage representation. Newer schemas
  // can still read this value, while older schemas avoid PGRST204 errors.
  const requestedDifficulty = input.difficulty || out.difficulty || 'Medium';
  const rawRequestedQType = String(input.qType || input.q_type || '').toLowerCase();
  const requestedQType = rawRequestedQType === 'matrix' ? 'match' : rawRequestedQType;
  if (requestedQType === 'statement_based') {
    const extractedStatements = extractStatementPair(input.question);
    out.statement1 = input.statement1 || out.statement1 || extractedStatements.statement1 || '';
    out.statement2 = input.statement2 || out.statement2 || extractedStatements.statement2 || '';
  }
  if (requestedQType === 'true_false') {
    out.opt_a = 'True';
    out.opt_b = 'False';
    out.opt_c = '';
    out.opt_d = '';
    const rawAnswer = String(input.correctOption || input.answer || out.correct_option || '').trim().toLowerCase();
    if (rawAnswer === 'true' || rawAnswer === 't' || rawAnswer === 'a') out.correct_option = 'A';
    if (rawAnswer === 'false' || rawAnswer === 'f' || rawAnswer === 'b') out.correct_option = 'B';
  }
  if (requestedQType === 'match') {
    out.column_b = normalizeColumnBRows(input.columnB || out.column_b || []);
    const combinations = input.matchOptions || out.match_options || {};
    const combinationText = value => Array.isArray(value)
      ? value.join(', ')
      : String(value || '');
    out.opt_a = combinationText(combinations.A || out.opt_a);
    out.opt_b = combinationText(combinations.B || out.opt_b);
    out.opt_c = combinationText(combinations.C || out.opt_c);
    out.opt_d = combinationText(combinations.D || out.opt_d);
  }
  out.solution_text = storeLegacyMetadata(
    out.solution_text,
    requestedDifficulty,
    requestedQType,
    {
      statement1: input.statement1 || out.statement1 || '',
      statement2: input.statement2 || out.statement2 || '',
      columnA: input.columnA || out.column_a || [],
      columnB: input.columnB || out.column_b || [],
      matchOptions: input.matchOptions || out.match_options || {},
      grandTest: input.grandTest || null,
      previousYear: input.previousYear || null
    }
  );
  delete out.difficulty;

  return out;
}


function toApi(row) {
  if (!row) return row;
  const output = {
    id:            row.id,
    createdAt:     row.created_at,
    updatedAt:     row.updated_at,
    createdBy:     row.created_by_name || '',
    updatedBy:     row.updated_by_name || '',
    reviewStatus:  row.review_status || 'pending',
    reviewMessage: row.review_message || '',
    reviewedAt:    row.reviewed_at || null,
    reviewedByName: row.reviewed_by_name || '',
    acceptedAt:    row.accepted_at || null,
    acceptedByName: row.accepted_by_name || '',
  };
  for (const [apiField, dbField] of Object.entries(fieldMap)) {
    output[apiField] = row[dbField];
  }
  const legacyDifficulty = readLegacyDifficulty(row.solution_text);
  const legacyQuestionType = readLegacyQuestionType(row.solution_text);
  const legacyData = readLegacyData(row.solution_text);
  const previousYearData = legacyData.previousYear || null;
  const grandTestData = legacyData.grandTest || (!previousYearData && isGrandTestKlass(row.klass)
    ? {
        paper: row.source || '',
        year: row.year || '',
        coverage: ['Subject-wise', 'PCM', 'PCB', 'PCMB'].includes(String(row.topic || ''))
          ? row.topic
          : 'Subject-wise',
      }
    : null);
  if (grandTestData) {
    output.grandTest = grandTestData;
    output.source = output.source || grandTestData.paper || '';
    output.year = output.year || grandTestData.year || '';
  }
  if (previousYearData) {
    output.previousYear = previousYearData;
    output.source = output.source || previousYearData.paper || '';
    output.year = output.year || previousYearData.year || '';
  }
  output.difficulty = row.difficulty || legacyDifficulty || 'Medium';
  output.qType = legacyQuestionType || output.qType;
  if (output.qType === 'statement_based') {
    const extractedStatements = extractStatementPair(row.question);
    output.statement1 = output.statement1 || legacyData.statement1 || extractedStatements.statement1 || '';
    output.statement2 = output.statement2 || legacyData.statement2 || extractedStatements.statement2 || '';
  }
  if (legacyQuestionType === 'true_false') {
    output.optA = output.optA || 'True';
    output.optB = output.optB || 'False';
    output.optC = '';
    output.optD = '';
    const rawAnswer = String(output.correctOption || row.correct_option || '').trim().toLowerCase();
    if (rawAnswer === 'true' || rawAnswer === 't') output.correctOption = 'A';
    if (rawAnswer === 'false' || rawAnswer === 'f') output.correctOption = 'B';
  }
  if (legacyQuestionType === 'match') {
    const hasColumnA = Array.isArray(output.columnA) && output.columnA.length > 0;
    const hasColumnB = Array.isArray(output.columnB) && output.columnB.length > 0;
    const hasOptionText = options => options && typeof options === 'object' &&
      ['A', 'B', 'C', 'D'].some(key => String(options[key] || '').trim());
    const hasMatchOptions = hasOptionText(output.matchOptions);
    output.columnA = hasColumnA ? output.columnA : (legacyData.columnA || []);
    output.columnB = normalizeColumnBRows(
      hasColumnB ? output.columnB : (legacyData.columnB || [])
    );
    const metadataOptions = legacyData.matchOptions && typeof legacyData.matchOptions === 'object'
      ? legacyData.matchOptions
      : {};
    const legacyColumnOptions = {
      A: row.opt_a || '',
      B: row.opt_b || '',
      C: row.opt_c || '',
      D: row.opt_d || ''
    };
    const hasLegacyColumnOptions = Object.values(legacyColumnOptions).some(Boolean);
    output.matchOptions = hasMatchOptions
      ? output.matchOptions
      : (hasOptionText(metadataOptions)
          ? metadataOptions
          : (hasLegacyColumnOptions ? legacyColumnOptions : {}));
  }
  output.solutionText = stripLegacyMetadata(row.solution_text);
  if (!output.numAnswer && (row.q_type === 'numerical' || row.q_type === 'integer')) {
    output.numAnswer = row.answer || row.correct_option || '';
  }
  if (row.q_type === 'assertion_reason' && row.question) {
    if (!output.assertion) {
      const assertionMatch = row.question.match(
        /(?:Assertion\s*(?:\(A\))?|\(A\)|A)\s*[:.\-]\s*([\s\S]*?)(?=\n\s*(?:Reason\s*(?:\(R\))?|\(R\)|R)\s*[:.\-]|$)/i
      );
      if (assertionMatch) output.assertion = assertionMatch[1].trim();
    }
    if (!output.reason) {
      const reasonMatch = row.question.match(
        /(?:Reason\s*(?:\(R\))?|\(R\)|R)\s*[:.\-]\s*([\s\S]*)$/i
      );
      if (reasonMatch) output.reason = reasonMatch[1].trim();
    }
  }
  return output;
}

// All logged-in roles can read questions
const READ_ROLES   = [requireAuth, requireRole('admin', 'adder', 'editor', 'viewer')];
// Adders create/import questions; editors update existing questions.
const CREATE_ROLES = [requireAuth, requireRole('admin', 'adder')];
const EDIT_ROLES   = [requireAuth, requireRole('admin', 'adder', 'editor')];
const DELETE_ROLES = [requireAuth, requireRole('admin', 'adder')];

const FACET_PAGE_SIZE = 1000;
const FACET_CACHE_TTL_MS = 60 * 1000;
const FACET_READ_CONCURRENCY = 6;
const FACET_CONTRIBUTOR_CACHE_TTL_MS = 60 * 1000;

const facetCache = new Map();
const facetCacheLoads = new Map();

let facetContributorCache = {
  expiresAt: 0,
  rows: [],
};

let facetContributorCacheLoad = null;
function applySubjectFilter(query, user, requestedSubject) {
  const userRole = String(user?.role || 'viewer').toLowerCase();
  const userSubject = canonicalSubject(user?.subject || 'All');
  const subject = userRole !== 'admin' && userSubject !== 'All'
    ? userSubject
    : canonicalSubject(requestedSubject || '');

  if (!subject || subject === 'All') return query;
  return subject === 'Mathematics'
    ? query.in('subject', ['Mathematics', 'Maths'])
    : query.eq('subject', subject);
}

// Multi-chapter filter (added). The existing single `chapter` param is left
// untouched; when two or more chapters are chosen the client sends them as
// repeated `chapters` params instead (?chapters=A&chapters=B).
const MAX_CHAPTER_FILTERS = 100;
function parseChapterList(value) {
  const values = Array.isArray(value) ? value : [value];
  return [...new Set(
    values
      .map(item => String(item ?? '').trim())
      .filter(Boolean)
  )].slice(0, MAX_CHAPTER_FILTERS);
}

// Saved Questions exam-type filter (added). 'NEET/JEE' combined questions
// belong to both NEET and JEE, so they match either exam.
const SAVED_QUESTION_EXAMS = ['NEET', 'JEE', 'KCET', 'NEET/JEE'];
function examFilterValues(exam) {
  const value = String(exam || '').trim();
  if (!SAVED_QUESTION_EXAMS.includes(value)) return [];
  if (value === 'NEET' || value === 'JEE') return [value, 'NEET/JEE'];
  return [value];
}

function isPaperQuestionSet(questionSet) {
  return ['grand_test', 'previous_year'].includes(String(questionSet || '').trim().toLowerCase());
}

// Grand Test / Previous Year questions keep their real class and chapter only
// inside the paper metadata (the DB columns hold 'Full Syllabus' /
// 'Previous Year Questions'), so those two filters are applied in memory.
function paperSetMetadataFilters(params) {
  if (!isPaperQuestionSet(params.questionSet)) return null;
  const klass = String(params.klass || '').replace(/^class\s*/i, '').trim();
  const chapters = parseChapterList([
    ...(params.chapter ? [params.chapter] : []),
    ...parseChapterList(params.chapters),
  ]);
  // Paper name (GT1, GT2… / Previous Year paper) and per-question concept
  // also live in the paper metadata (added).
  const paper = String(params.paper || '').trim();
  const paperYear = String(params.paperYear || '').trim();
  // Previous Year session / series (e.g. "24 Jan Morning"). Only applied when
  // the client sends it; an empty value means "the paper without a session".
  const paperSession = params.paperSession === undefined ? null : String(params.paperSession || '').trim();
  const concept = String(params.concept || '').trim();
  if (!klass && !chapters.length && !paper && !concept) return null;
  return { klass, chapters: new Set(chapters), paper, paperYear, paperSession, concept };
}

function paperMetadataOf(question) {
  return question?.previousYear || question?.grandTest || {};
}

function matchesPaperSetMetadata(question, filters) {
  if (!filters) return true;
  const metadata = paperMetadataOf(question);
  const klass = String(metadata.klass || '').replace(/^class\s*/i, '').trim();
  const chapter = String(metadata.chapter || '').trim();
  if (filters.klass && klass !== filters.klass) return false;
  if (filters.chapters.size && !filters.chapters.has(chapter)) return false;
  if (filters.paper && String(metadata.paper || question?.source || '').trim() !== filters.paper) return false;
  if (filters.paperYear && String(metadata.year || question?.year || '').trim() !== filters.paperYear) return false;
  if (filters.paper && filters.paperSession !== null && filters.paperSession !== undefined
    && String(metadata.session || '').trim().toLowerCase() !== filters.paperSession.toLowerCase()) return false;
  if (filters.concept && String(metadata.concept || '').trim() !== filters.concept) return false;
  return true;
}

// ── Grand Test paper names (added) ──────────────────────────────────────
// Grand Test papers are named automatically and numbered separately for each
// exam type: NEET GT1, NEET GT2… / JEE GT1… / KCET GT1…. The next number is
// one more than both the number of that exam's distinct Grand Test papers and
// its highest existing GT number, so a name is never reused (even after deletes
// or alongside older papers with custom names such as "ReNEET").
const GT_PAPER_NAME_RE = /^(?:(?:NEET|JEE|KCET)\s+)?GT\s*(\d+)$/i;
const GT_PAPER_EXAMS = ['NEET', 'JEE', 'KCET'];

async function readGrandTestPaperNames(exam) {
  const names = new Set();
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabaseControl
      .from('questions')
      .select('source')
      .in('klass', ['Full Syllabus', 'Class Full Syllabus'])
      .neq('chapter', 'Previous Year Questions')
      .overlaps('exams', [exam])
      .range(from, from + PAGE - 1);
    if (error) throw error;
    (data || []).forEach(row => {
      const name = String(row?.source || '').trim();
      if (name) names.add(name);
    });
    if (!data || data.length < PAGE) break;
  }
  return names;
}

function nextGrandTestPaperName(existingNames, exam) {
  const names = existingNames instanceof Set ? existingNames : new Set(existingNames || []);
  const upper = new Set([...names].map(name => String(name).trim().toUpperCase().replace(/\s+/g, '')));
  let highest = 0;
  names.forEach(name => {
    const match = String(name).trim().match(GT_PAPER_NAME_RE);
    if (match) highest = Math.max(highest, Number(match[1]) || 0);
  });
  let next = Math.max(highest, names.size) + 1;
  while (upper.has(`${exam}GT${next}`)) next += 1;
  return `${exam} GT${next}`;
}

function applyQuestionFilters(query, params) {
  const klass = String(params.klass || '').replace(/^class\s*/i, '').trim();
  const chapter = String(params.chapter || '').trim();
  const concept = String(params.concept || params.topic || '').trim();
  const requestedType = String(params.qType || '').toLowerCase();
  const createdBy = String(params.createdBy || '').trim();
  const search = String(params.search || '').trim().slice(0, 200);
  const questionSet = String(params.questionSet || '').trim().toLowerCase();
  const paperSet = isPaperQuestionSet(questionSet);
  const examValues = examFilterValues(params.exam);
  const year = String(params.year || '').trim();

  if (questionSet === 'grand_test') {
    query = query.in('klass', ['Full Syllabus', 'Class Full Syllabus']);
    query = query.neq('chapter', 'Previous Year Questions');
  } else if (questionSet === 'previous_year') {
    query = query
      .in('klass', ['Full Syllabus', 'Class Full Syllabus'])
      .eq('chapter', 'Previous Year Questions');
  } else {
    if (klass) query = query.in('klass', [klass, `Class ${klass}`]);
    // Chapter-wise (and the default, no set chosen): Grand Test and Previous
    // Year questions are included ONLY when their own set is selected.
    query = query
      .neq('klass', 'Full Syllabus')
      .neq('klass', 'Class Full Syllabus');
  }
  // Paper sets: class/chapter come from metadata (see paperSetMetadataFilters).
  if (!paperSet && chapter) query = query.eq('chapter', chapter);
  const chapterList = paperSet ? [] : parseChapterList(params.chapters);
  if (chapterList.length) query = query.in('chapter', chapterList);
  if (examValues.length) query = query.overlaps('exams', examValues);
  if (questionSet === 'previous_year' && /^\d{4}$/.test(year)) query = query.eq('year', year);
  // Paper sets: concept lives in metadata (see paperSetMetadataFilters).
  if (concept && !paperSet) query = query.eq('topic', concept);
  // Paper name is also a real column (source), so narrow the read with it.
  const paperName = paperSet ? String(params.paper || '').trim() : '';
  if (paperName) query = query.eq('source', paperName);
  if (search) query = query.ilike('question', `%${search}%`);
  if (createdBy) {
    query = isValidUuid(createdBy)
      ? query.eq('created_by', createdBy)
      : query.eq('created_by_name', createdBy);
  }

  if (requestedType) {
    const visibleType = requestedType === 'matrix' ? 'match' : requestedType;
    if (['statement_based', 'match', 'true_false'].includes(visibleType)) {
      query = query.ilike('solution_text', `%[QBP_TYPE:${visibleType}]%`);
    } else {
      query = query.eq('q_type', normalizeQType(visibleType));
    }
  }

  const timeframe = String(params.timeframe || '').toLowerCase();
  if (['today', 'week', 'month'].includes(timeframe)) {
    const now = new Date();
    const cutoff = new Date(now);
    if (timeframe === 'today') cutoff.setHours(0, 0, 0, 0);
    if (timeframe === 'week') cutoff.setDate(now.getDate() - 7);
    if (timeframe === 'month') cutoff.setDate(now.getDate() - 30);
    query = query.gte('created_at', cutoff.toISOString());
  }
  return query;
}

function facetCacheKey(subject, klass) {
  return [
    canonicalSubject(subject || '') || 'All',
    normalizedQuestionClass(klass || '') || 'All',
  ].join('|');
}

function applyFacetScope(query, subject, klass) {
  const normalizedSubject=canonicalSubject(subject || '');
  const normalizedClass=normalizedQuestionClass(klass || '');

  if(normalizedSubject && normalizedSubject!=='All'){
    query=normalizedSubject==='Mathematics'
      ? query.in('subject',['Mathematics','Maths'])
      : query.eq('subject',normalizedSubject);
  }

  if(normalizedClass){
    query=query.in('klass',[
      normalizedClass,
      `Class ${normalizedClass}`,
    ]);
  }

  return query;
}

async function firstFacetPage(client, subject, klass) {
  let query=client
    .from('questions')
    .select(
      'subject, klass, chapter, topic, q_type, created_by, created_by_name',
      {count:'exact'}
    );

  query=applyFacetScope(query,subject,klass);

  const result=await query.range(
    0,
    FACET_PAGE_SIZE-1
  );

  if(result.error)throw result.error;

  return {
    client,
    count:Math.max(0,Number(result.count)||0),
    rows:result.data||[],
  };
}

async function readFacetPage(client, subject, klass, from, to) {
  let query=client
    .from('questions')
    .select('subject, klass, chapter, topic, q_type, created_by, created_by_name');

  query=applyFacetScope(query,subject,klass);

  const result=await query.range(from,to);

  if(result.error)throw result.error;

  return result.data||[];
}

async function readFacetRows(subject='', klass='') {
  const cacheKey=facetCacheKey(subject,klass);
  const cached=facetCache.get(cacheKey);

  if(cached && cached.expiresAt>Date.now()){
    return cached.rows;
  }

  if(facetCacheLoads.has(cacheKey)){
    return facetCacheLoads.get(cacheKey);
  }

  const load=(async()=>{
    // Use the exact same shard selection strategy as Saved Questions itself.
    // Subject/Class combinations therefore avoid scanning unrelated databases.
    const clients=questionReadSourcesFor(subject,klass);
    const uniqueClients=[
      ...new Set(clients)
    ];

    // First page + count for each relevant shard in parallel.
    const firstPages=await Promise.all(
      uniqueClients.map(client=>
        firstFacetPage(
          client,
          subject,
          klass
        )
      )
    );

    const rows=[];
    const remainingPages=[];

    for(const source of firstPages){
      rows.push(...source.rows);

      for(
        let from=FACET_PAGE_SIZE;
        from<source.count;
        from+=FACET_PAGE_SIZE
      ){
        remainingPages.push({
          client:source.client,
          from,
          to:Math.min(
            source.count-1,
            from+FACET_PAGE_SIZE-1
          ),
        });
      }
    }

    // Read remaining metadata pages with a global concurrency cap. This is
    // much quicker than one-page-at-a-time but avoids an uncontrolled burst.
    for(
      let index=0;
      index<remainingPages.length;
      index+=FACET_READ_CONCURRENCY
    ){
      const batch=remainingPages.slice(
        index,
        index+FACET_READ_CONCURRENCY
      );

      const batchRows=await Promise.all(
        batch.map(page=>
          readFacetPage(
            page.client,
            subject,
            klass,
            page.from,
            page.to
          )
        )
      );

      batchRows.forEach(pageRows=>
        rows.push(...pageRows)
      );
    }

    facetCache.set(cacheKey,{
      expiresAt:Date.now()+FACET_CACHE_TTL_MS,
      rows,
    });

    // Keep the number of cached filter scopes bounded.
    if(facetCache.size>24){
      const now=Date.now();

      for(const [key,value] of facetCache){
        if(value.expiresAt<=now){
          facetCache.delete(key);
        }
      }

      while(facetCache.size>24){
        facetCache.delete(
          facetCache.keys().next().value
        );
      }
    }

    return rows;
  })();

  facetCacheLoads.set(cacheKey,load);

  try{
    return await load;
  }finally{
    facetCacheLoads.delete(cacheKey);
  }
}

async function readFacetContributorUsers(){
  if(
    facetContributorCache.expiresAt>Date.now() &&
    facetContributorCache.rows.length
  ){
    return facetContributorCache.rows;
  }

  if(facetContributorCacheLoad){
    return facetContributorCacheLoad;
  }

  facetContributorCacheLoad=(async()=>{
    const {
      data,
      error,
    }=await supabaseControl
      .from('users')
      .select('id, name, role')
      .in('role',['admin','adder']);

    if(error)throw error;

    const rows=data||[];

    facetContributorCache={
      expiresAt:
        Date.now()+
        FACET_CONTRIBUTOR_CACHE_TTL_MS,
      rows,
    };

    return rows;
  })();

  try{
    return await facetContributorCacheLoad;
  }finally{
    facetContributorCacheLoad=null;
  }
}
// Distinct years of saved Previous Year questions, newest first (added).
// Reads only the year column; a failure just leaves the Year dropdown empty.
async function readPreviousYearFacetYears(subject, exam) {
  try {
    // Years follow the selected exam type (NEET also covers NEET/JEE, etc.).
    const examValues = examFilterValues(exam);
    const years = new Set();
    for (const client of new Set(questionReadSourcesFor(subject, 'Full Syllabus'))) {
      for (let from = 0; ; from += FACET_PAGE_SIZE) {
        let query = client
          .from('questions')
          .select(examValues.length ? 'year, exams' : 'year')
          .in('klass', ['Full Syllabus', 'Class Full Syllabus'])
          .eq('chapter', 'Previous Year Questions')
          .range(from, from + FACET_PAGE_SIZE - 1);
        query = applyFacetScope(query, subject, '');
        const { data, error } = await query;
        if (error) throw error;
        (data || []).forEach(row => {
          if (examValues.length && !(Array.isArray(row?.exams) ? row.exams : []).some(value => examValues.includes(String(value || '').trim()))) return;
          const year = String(row?.year || '').trim();
          if (/^\d{4}$/.test(year)) years.add(year);
        });
        if (!data || data.length < FACET_PAGE_SIZE) break;
      }
    }
    return [...years].sort((a, b) => b.localeCompare(a));
  } catch (_) {
    return [];
  }
}

// Paper-set dropdown values (added): paper name, and the class / chapter /
// concept stored in each question's paper metadata. Reads only the control
// DB paper rows, cached briefly like the other facets. A failure just leaves
// the Paper / Concept dropdowns empty.
const paperFacetCache = new Map();

async function readPaperFacetRows(subject, questionSet) {
  const cacheKey = `${canonicalSubject(subject || '') || 'All'}|${questionSet}`;
  const cached = paperFacetCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.rows;
  const rows = [];
  const PAGE = 500;
  for (const client of new Set(questionReadSourcesFor(subject, 'Full Syllabus'))) {
    for (let from = 0; ; from += PAGE) {
      let query = client
        .from('questions')
        .select('id, subject, klass, chapter, source, year, exams, solution_text')
        .in('klass', ['Full Syllabus', 'Class Full Syllabus'])
        .range(from, from + PAGE - 1);
      query = questionSet === 'previous_year'
        ? query.eq('chapter', 'Previous Year Questions')
        : query.neq('chapter', 'Previous Year Questions');
      query = applyFacetScope(query, subject, '');
      const { data, error } = await query;
      if (error) throw error;
      (data || []).forEach(row => {
        const legacyData = readLegacyData(row.solution_text);
        const metadata = (questionSet === 'previous_year'
          ? legacyData.previousYear
          : legacyData.grandTest) || {};
        rows.push({
          subject: canonicalSubject(row.subject),
          paper: String(metadata.paper || row.source || '').trim(),
          year: String(metadata.year || row.year || '').trim(),
          klass: String(metadata.klass || '').replace(/^class\s*/i, '').trim(),
          chapter: String(metadata.chapter || '').trim(),
          concept: String(metadata.concept || '').trim(),
          session: String(metadata.session || '').trim(),
          coverage: String(metadata.coverage || '').trim(),
          exams: Array.isArray(row.exams) ? row.exams.map(value => String(value || '').trim()) : [],
        });
      });
      if (!data || data.length < PAGE) break;
    }
  }
  paperFacetCache.set(cacheKey, { expiresAt: Date.now() + FACET_CACHE_TTL_MS, rows });
  if (paperFacetCache.size > 24) paperFacetCache.delete(paperFacetCache.keys().next().value);
  return rows;
}

function paperSortKey(name) {
  const match = String(name || '').match(GT_PAPER_NAME_RE);
  return match ? Number(match[1]) : Number.POSITIVE_INFINITY;
}

async function readPaperFacets(subject, questionSet, params) {
  try {
    const rows = await readPaperFacetRows(subject, questionSet);
    const klass = String(params.klass || '').replace(/^class\s*/i, '').trim();
    const chapters = new Set(parseChapterList([
      ...(params.chapter ? [params.chapter] : []),
      ...parseChapterList(params.chapters),
    ]));
    const paper = String(params.paper || '').trim();
    const paperYear = String(params.paperYear || '').trim();
    const paperSession = params.paperSession === undefined ? null : String(params.paperSession || '').trim().toLowerCase();
    const year = String(params.year || '').trim();
    // Papers / concepts follow the selected exam type too.
    const examValues = examFilterValues(params.exam);
    const matchesExam = row => !examValues.length || (row.exams || []).some(value => examValues.includes(value));

    const papers = new Map();
    rows.forEach(row => {
      if (!row.paper) return;
      if (!matchesExam(row)) return;
      if (questionSet === 'previous_year' && /^\d{4}$/.test(year) && row.year !== year) return;
      // Previous Year papers are listed per session / series too
      // (e.g. JEE MAINS · 2026 · 24 JAN MORNING · PCM).
      const isPyq = questionSet === 'previous_year';
      const session = isPyq ? (row.session || '') : '';
      const key = `${row.paper}|${isPyq ? row.year : ''}|${session.toLowerCase()}`;
      if (!papers.has(key)) {
        papers.set(key, { paper: row.paper, year: isPyq ? row.year : '', session, coverage: isPyq ? (row.coverage || '') : '' });
      } else if (isPyq && !papers.get(key).coverage && row.coverage) {
        papers.get(key).coverage = row.coverage;
      }
    });

    const concepts = new Set();
    rows.forEach(row => {
      if (!row.concept) return;
      if (!matchesExam(row)) return;
      if (paper && row.paper !== paper) return;
      if (paperYear && row.year !== paperYear) return;
      if (paper && paperSession !== null && (row.session || '').toLowerCase() !== paperSession) return;
      if (klass && row.klass !== klass) return;
      if (chapters.size && !chapters.has(row.chapter)) return;
      concepts.add(row.concept);
    });

    return {
      papers: [...papers.values()].sort((a, b) =>
        questionSet === 'grand_test'
          ? (paperSortKey(a.paper) - paperSortKey(b.paper)) || a.paper.localeCompare(b.paper)
          : (b.year.localeCompare(a.year) || a.paper.localeCompare(b.paper) || (a.session || '').localeCompare(b.session || ''))
      ),
      paperConcepts: [...concepts].sort((a, b) => a.localeCompare(b)),
    };
  } catch (_) {
    return { papers: [], paperConcepts: [] };
  }
}

// ── CHAPTER / CONCEPT NAME MANAGEMENT (added) ───────────────────────────
// Admins and Adders (Adders only in their assigned subject) can add, rename,
// merge and delete chapter and concept names for one Subject + Class.
//  • Rename / Merge move every saved question from the old name to the new
//    one: chapter-wise rows (chapter / topic column in the subject shard) and
//    Grand Test / Previous Year rows (chapter / concept inside paper metadata).
//  • Delete is refused while any question still uses the name.
//  • List changes are stored in control DB table taxonomy_overrides
//    (migrations/08_taxonomy_overrides.sql). No rows = unchanged behaviour.
const TAXONOMY_SUBJECTS = ['Physics', 'Chemistry', 'Biology', 'Mathematics'];
const TAXONOMY_CLASSES = ['11', '12'];

function cleanTaxonomyName(value) {
  return String(value || '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 150);
}

function taxonomySubjectVariants(subject) {
  return subject === 'Mathematics' ? ['Mathematics', 'Maths'] : [subject];
}

function readTaxonomyScope(input) {
  const kind = String(input?.kind || '').trim().toLowerCase();
  const subject = canonicalSubject(input?.subject || '');
  const klass = String(input?.klass || '').replace(/^class\s*/i, '').trim();
  const chapter = cleanTaxonomyName(input?.chapter);
  if (!['chapter', 'concept'].includes(kind)) return { error: 'Choose chapter or concept.' };
  if (!TAXONOMY_SUBJECTS.includes(subject)) return { error: 'Choose a valid subject.' };
  if (!TAXONOMY_CLASSES.includes(klass)) return { error: 'Choose Class 11 or 12.' };
  if (kind === 'concept' && !chapter) return { error: 'Choose the chapter this concept belongs to.' };
  return { kind, subject, klass, chapter: kind === 'concept' ? chapter : '' };
}

function isMissingTaxonomyTable(error) {
  const text = `${error?.code || ''} ${error?.message || ''}`;
  return /42P01|PGRST205|taxonomy_overrides/i.test(text);
}

const TAXONOMY_TABLE_MESSAGE =
  'Chapter/concept list storage is not set up yet. Run migrations/08_taxonomy_overrides.sql in the control Supabase project.';

// Every Grand Test / Previous Year row of this subject whose metadata matches.
async function readMatchingPaperRows(scope, name) {
  const matches = [];
  const PAGE = 500;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabaseControl
      .from('questions')
      .select('id, subject, solution_text')
      .in('klass', ['Full Syllabus', 'Class Full Syllabus'])
      .in('subject', taxonomySubjectVariants(scope.subject))
      .range(from, from + PAGE - 1);
    if (error) throw error;
    (data || []).forEach(row => {
      const legacyData = readLegacyData(row.solution_text);
      ['grandTest', 'previousYear'].forEach(setKey => {
        const metadata = legacyData[setKey];
        if (!metadata || typeof metadata !== 'object') return;
        const klass = String(metadata.klass || '').replace(/^class\s*/i, '').trim();
        if (klass !== scope.klass) return;
        const chapter = String(metadata.chapter || '').trim();
        const concept = String(metadata.concept || '').trim();
        const hit = scope.kind === 'chapter'
          ? chapter === name
          : chapter === scope.chapter && concept === name;
        if (hit) matches.push({ row, legacyData, setKey });
      });
    });
    if (!data || data.length < PAGE) break;
  }
  return matches;
}

async function countTaxonomyUsage(scope, name) {
  const client = questionClientFor(scope.subject, scope.klass);
  let query = client
    .from('questions')
    .select('id', { count: 'exact', head: true })
    .in('subject', taxonomySubjectVariants(scope.subject))
    .in('klass', [scope.klass, `Class ${scope.klass}`]);
  query = scope.kind === 'chapter'
    ? query.eq('chapter', name)
    : query.eq('chapter', scope.chapter).eq('topic', name);
  const { count, error } = await query;
  if (error) throw error;
  const paperRows = await readMatchingPaperRows(scope, name);
  const grandTest = paperRows.filter(item => item.setKey === 'grandTest').length;
  const previousYear = paperRows.filter(item => item.setKey === 'previousYear').length;
  const chapterWise = Number(count) || 0;
  return { chapterWise, grandTest, previousYear, total: chapterWise + grandTest + previousYear };
}

// Moves questions from one name to another. Re-running it is safe: anything
// already moved no longer matches the old name.
async function moveTaxonomyQuestions(scope, fromName, toName, user) {
  const client = questionClientFor(scope.subject, scope.klass);
  const update = scope.kind === 'chapter' ? { chapter: toName } : { topic: toName };
  if (isValidUuid(user?.userId)) update.updated_by = user.userId;
  update.updated_by_name = user?.name || '';
  let query = client
    .from('questions')
    .update(update)
    .in('subject', taxonomySubjectVariants(scope.subject))
    .in('klass', [scope.klass, `Class ${scope.klass}`]);
  query = scope.kind === 'chapter'
    ? query.eq('chapter', fromName)
    : query.eq('chapter', scope.chapter).eq('topic', fromName);
  const { data, error } = await query.select('id');
  if (error) throw error;
  const chapterWise = (data || []).length;

  // Paper metadata lives in the [QBP_DATA:…] marker of solution_text. Only
  // that marker is rewritten; question text and solution stay byte-identical.
  const paperMatches = await readMatchingPaperRows(scope, fromName);
  const changedRows = new Map();
  paperMatches.forEach(({ row, legacyData, setKey }) => {
    const entry = changedRows.get(row.id) || { row, legacyData };
    const metadata = { ...entry.legacyData[setKey] };
    if (scope.kind === 'chapter') metadata.chapter = toName;
    else metadata.concept = toName;
    entry.legacyData = { ...entry.legacyData, [setKey]: metadata };
    changedRows.set(row.id, entry);
  });
  let paper = 0;
  for (const { row, legacyData } of changedRows.values()) {
    const marker = `[QBP_DATA:${encodeMarkerText(JSON.stringify(legacyData))}]`;
    const solutionText = String(row.solution_text || '').replace(DATA_MARKER_RE, () => marker);
    const paperUpdate = { solution_text: solutionText, updated_by_name: user?.name || '' };
    if (isValidUuid(user?.userId)) paperUpdate.updated_by = user.userId;
    const { error: paperError } = await supabaseControl
      .from('questions')
      .update(paperUpdate)
      .eq('id', row.id);
    if (paperError) {
      const failure = new Error(`Stopped after moving ${chapterWise + paper} question(s): ${paperError.message}. Run the same action again to finish.`);
      failure.partial = true;
      throw failure;
    }
    paper += 1;
  }
  return { chapterWise, paper, total: chapterWise + paper };
}

async function upsertTaxonomyOverride(scope, name, state, user) {
  const row = {
    kind: scope.kind,
    subject: scope.subject,
    klass: scope.klass,
    chapter: scope.chapter,
    name,
    state,
    created_by_name: user?.name || '',
    updated_at: new Date().toISOString(),
  };
  if (isValidUuid(user?.userId)) row.created_by = user.userId;
  const { error } = await supabaseControl
    .from('taxonomy_overrides')
    .upsert(row, { onConflict: 'kind,subject,klass,chapter,name' });
  if (error) throw error;
}

async function deleteTaxonomyOverride(scope, name) {
  const { data, error } = await supabaseControl
    .from('taxonomy_overrides')
    .delete()
    .eq('kind', scope.kind)
    .eq('subject', scope.subject)
    .eq('klass', scope.klass)
    .eq('chapter', scope.chapter)
    .eq('name', name)
    .select('id');
  if (error) throw error;
  return (data || []).length;
}

// Concept suggestions saved under a renamed chapter move with it.
async function moveConceptOverridesToChapter(scope, fromChapter, toChapter, user) {
  const { data, error } = await supabaseControl
    .from('taxonomy_overrides')
    .select('name, state')
    .eq('kind', 'concept')
    .eq('subject', scope.subject)
    .eq('klass', scope.klass)
    .eq('chapter', fromChapter);
  if (error) throw error;
  for (const item of data || []) {
    const conceptScope = { ...scope, kind: 'concept', chapter: toChapter };
    await upsertTaxonomyOverride(conceptScope, item.name, item.state, user);
    await deleteTaxonomyOverride({ ...scope, kind: 'concept', chapter: fromChapter }, item.name);
  }
}

async function taxonomyActor(req, res, subject) {
  const effectiveUser = await getEffectiveUser(req.user);
  if (!hasSubjectAccess(effectiveUser, subject)) {
    res.status(403).json({ error: 'You can manage chapters and concepts only in your assigned subject.' });
    return null;
  }
  return { userId: req.user?.userId, name: req.user?.name || effectiveUser?.name || '' };
}

function clearQuestionFacetCaches() {
  facetCache.clear();
  paperFacetCache.clear();
}

// All list overrides; read by every signed-in user to build the dropdowns.
router.get('/taxonomy', ...READ_ROLES, async (req, res) => {
  try {
    const { data, error } = await supabaseControl
      .from('taxonomy_overrides')
      .select('kind, subject, klass, chapter, name, state')
      .order('created_at', { ascending: true });
    if (error) {
      if (isMissingTaxonomyTable(error)) return res.json({ available: false, overrides: [] });
      throw error;
    }
    res.json({ available: true, overrides: data || [] });
  } catch (error) {
    res.status(500).json({ error: 'Failed to load chapter/concept lists.', details: error.message });
  }
});

// Concepts of one chapter with their question counts (manager page).
router.get('/taxonomy/concepts', ...CREATE_ROLES, async (req, res) => {
  try {
    const scope = readTaxonomyScope({ ...req.query, kind: 'concept' });
    if (scope.error) return res.status(400).json({ error: scope.error });
    if (!(await taxonomyActor(req, res, scope.subject))) return;

    const counts = new Map();
    const bump = (name, field) => {
      const clean = String(name || '').trim();
      if (!clean) return;
      const entry = counts.get(clean) || { name: clean, chapterWise: 0, grandTest: 0, previousYear: 0, added: false };
      entry[field] += 1;
      counts.set(clean, entry);
    };
    const client = questionClientFor(scope.subject, scope.klass);
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await client
        .from('questions')
        .select('topic')
        .in('subject', taxonomySubjectVariants(scope.subject))
        .in('klass', [scope.klass, `Class ${scope.klass}`])
        .eq('chapter', scope.chapter)
        .range(from, from + PAGE - 1);
      if (error) throw error;
      (data || []).forEach(row => bump(row.topic, 'chapterWise'));
      if (!data || data.length < PAGE) break;
    }
    const paperRows = await readMatchingPaperRows({ ...scope, kind: 'chapter' }, scope.chapter);
    paperRows.forEach(({ legacyData, setKey }) => bump(legacyData[setKey]?.concept, setKey));

    const overrides = await supabaseControl
      .from('taxonomy_overrides')
      .select('name')
      .eq('kind', 'concept')
      .eq('subject', scope.subject)
      .eq('klass', scope.klass)
      .eq('chapter', scope.chapter)
      .eq('state', 'added');
    if (overrides.error && !isMissingTaxonomyTable(overrides.error)) throw overrides.error;
    (overrides.data || []).forEach(row => {
      const clean = String(row.name || '').trim();
      if (!clean) return;
      const entry = counts.get(clean) || { name: clean, chapterWise: 0, grandTest: 0, previousYear: 0, added: false };
      entry.added = true;
      counts.set(clean, entry);
    });

    const concepts = [...counts.values()]
      .map(entry => ({ ...entry, total: entry.chapterWise + entry.grandTest + entry.previousYear }))
      .sort((a, b) => a.name.localeCompare(b.name));
    res.json({ concepts });
  } catch (error) {
    res.status(500).json({ error: 'Failed to load concepts.', details: error.message });
  }
});

// How many questions use a chapter / concept name.
router.get('/taxonomy/usage', ...CREATE_ROLES, async (req, res) => {
  try {
    const scope = readTaxonomyScope(req.query);
    if (scope.error) return res.status(400).json({ error: scope.error });
    const name = cleanTaxonomyName(req.query.name);
    if (!name) return res.status(400).json({ error: 'Name is required.' });
    if (!(await taxonomyActor(req, res, scope.subject))) return;
    res.json(await countTaxonomyUsage(scope, name));
  } catch (error) {
    res.status(500).json({ error: 'Failed to count questions.', details: error.message });
  }
});

router.post('/taxonomy/add', ...CREATE_ROLES, async (req, res) => {
  try {
    const scope = readTaxonomyScope(req.body);
    if (scope.error) return res.status(400).json({ error: scope.error });
    const name = cleanTaxonomyName(req.body?.name);
    if (!name) return res.status(400).json({ error: 'Name is required.' });
    const actor = await taxonomyActor(req, res, scope.subject);
    if (!actor) return;
    await upsertTaxonomyOverride(scope, name, 'added', actor);
    clearQuestionFacetCaches();
    await writeAuditLog({
      userId: actor.userId, userName: actor.name, action: `TAXONOMY_ADD_${scope.kind.toUpperCase()}`,
      resourceType: 'taxonomy', resourceId: name, details: { ...scope, name },
    });
    res.json({ ok: true });
  } catch (error) {
    if (isMissingTaxonomyTable(error)) return res.status(503).json({ error: TAXONOMY_TABLE_MESSAGE });
    res.status(500).json({ error: 'Failed to add name.', details: error.message });
  }
});

// action = 'rename' (new name) or 'merge' (into an existing name). Both move
// every question; the old name is then hidden from the lists.
router.post('/taxonomy/move', ...CREATE_ROLES, async (req, res) => {
  try {
    const scope = readTaxonomyScope(req.body);
    if (scope.error) return res.status(400).json({ error: scope.error });
    const action = String(req.body?.action || '').toLowerCase() === 'merge' ? 'merge' : 'rename';
    const fromName = cleanTaxonomyName(req.body?.from);
    const toName = cleanTaxonomyName(req.body?.to);
    if (!fromName || !toName) return res.status(400).json({ error: 'Both the old and the new name are required.' });
    if (fromName === toName) return res.status(400).json({ error: 'The new name is the same as the old name.' });
    const actor = await taxonomyActor(req, res, scope.subject);
    if (!actor) return;

    // Check list storage first so a missing table never leaves a half-done move.
    const probe = await supabaseControl.from('taxonomy_overrides').select('id').limit(1);
    if (probe.error && isMissingTaxonomyTable(probe.error)) {
      return res.status(503).json({ error: TAXONOMY_TABLE_MESSAGE });
    }

    const moved = await moveTaxonomyQuestions(scope, fromName, toName, actor);
    clearQuestionFacetCaches();

    if (scope.kind === 'chapter') {
      await upsertTaxonomyOverride(scope, toName, 'added', actor);
      await upsertTaxonomyOverride(scope, fromName, 'removed', actor);
      await moveConceptOverridesToChapter(scope, fromName, toName, actor);
    } else {
      const removed = await deleteTaxonomyOverride(scope, fromName);
      if (removed || action === 'rename') await upsertTaxonomyOverride(scope, toName, 'added', actor);
    }

    await writeAuditLog({
      userId: actor.userId, userName: actor.name,
      action: `TAXONOMY_${action.toUpperCase()}_${scope.kind.toUpperCase()}`,
      resourceType: 'taxonomy', resourceId: fromName,
      details: { ...scope, from: fromName, to: toName, moved },
    });
    res.json({ ok: true, moved });
  } catch (error) {
    clearQuestionFacetCaches();
    if (isMissingTaxonomyTable(error)) return res.status(503).json({ error: TAXONOMY_TABLE_MESSAGE });
    res.status(500).json({ error: error.partial ? error.message : 'Failed to move questions.', details: error.message });
  }
});

router.post('/taxonomy/delete', ...CREATE_ROLES, async (req, res) => {
  try {
    const scope = readTaxonomyScope(req.body);
    if (scope.error) return res.status(400).json({ error: scope.error });
    const name = cleanTaxonomyName(req.body?.name);
    if (!name) return res.status(400).json({ error: 'Name is required.' });
    const actor = await taxonomyActor(req, res, scope.subject);
    if (!actor) return;

    const usage = await countTaxonomyUsage(scope, name);
    if (usage.total > 0) {
      return res.status(409).json({
        error: `${usage.total} question(s) still use "${name}". Merge it into another ${scope.kind} first.`,
        usage,
      });
    }

    if (scope.kind === 'chapter') {
      await upsertTaxonomyOverride(scope, name, 'removed', actor);
    } else {
      await deleteTaxonomyOverride(scope, name);
    }
    clearQuestionFacetCaches();
    await writeAuditLog({
      userId: actor.userId, userName: actor.name, action: `TAXONOMY_DELETE_${scope.kind.toUpperCase()}`,
      resourceType: 'taxonomy', resourceId: name, details: { ...scope, name },
    });
    res.json({ ok: true });
  } catch (error) {
    if (isMissingTaxonomyTable(error)) return res.status(503).json({ error: TAXONOMY_TABLE_MESSAGE });
    res.status(500).json({ error: 'Failed to delete name.', details: error.message });
  }
});

// Next automatic Grand Test paper name for one exam type, e.g. "NEET GT4" (added).
router.get('/grand-test/next-paper', ...CREATE_ROLES, async (req, res) => {
  const exam = String(req.query.exam || '').trim().toUpperCase();
  if (!GT_PAPER_EXAMS.includes(exam)) {
    return res.status(400).json({ error: 'exam must be NEET, JEE or KCET.' });
  }
  try {
    const names = await readGrandTestPaperNames(exam);
    res.json({ paper: nextGrandTestPaperName(names, exam), existingPapers: names.size });
  } catch (error) {
    res.status(500).json({ error: 'Failed to assign Grand Test paper name.', details: error.message });
  }
});

// ── Whole-paper duplicate check for Grand Test / Previous Year imports ──
// Paper imports are not checked question by question. Instead the pasted
// paper is compared with every saved paper of the same kind (GT1, GT2… or
// "NEET 2024", "JEE Main 2023"…) and the server reports how many of the
// pasted questions each saved paper already contains.
async function readSavedPaperIndex(questionSet) {
  const papers = new Map();
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    let query = supabaseControl
      .from('questions')
      .select('id, source, year, question, solution_text')
      .in('klass', ['Full Syllabus', 'Class Full Syllabus'])
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1);
    query = questionSet === 'previous_year'
      ? query.eq('chapter', 'Previous Year Questions')
      : query.neq('chapter', 'Previous Year Questions');
    const { data, error } = await query;
    if (error) throw error;
    for (const row of data || []) {
      const legacy = readLegacyData(row.solution_text);
      const meta = (questionSet === 'previous_year' ? legacy.previousYear : legacy.grandTest) || {};
      const paper = String(row.source || meta.paper || '').trim();
      const year = questionSet === 'previous_year' ? String(row.year || meta.year || '').trim() : '';
      // JEE session / NEET-KCET series makes it a different paper (e.g. JEE Main 2024 Session 1 vs 2).
      const session = questionSet === 'previous_year' ? String(meta.session || '').trim() : '';
      if (!paper) continue;
      const key = `${paper.toLowerCase()}\u0000${year}\u0000${session.toLowerCase()}`;
      if (!papers.has(key)) papers.set(key, { paper, year, session, questions: 0, keys: new Set() });
      const entry = papers.get(key);
      entry.questions += 1;
      const normalized = normalizeDuplicateQuestion(row.question);
      if (normalized) entry.keys.add(normalized);
    }
    if (!data || data.length < PAGE) break;
  }
  return papers;
}

router.post('/paper-duplicates', ...CREATE_ROLES, async (req, res) => {
  const questionSet = String(req.body?.questionSet || '').trim().toLowerCase();
  if (!isPaperQuestionSet(questionSet)) {
    return res.status(400).json({ error: 'questionSet must be grand_test or previous_year.' });
  }
  const questions = Array.isArray(req.body?.questions) ? req.body.questions : [];
  if (!questions.length || questions.length > 1000) {
    return res.status(400).json({ error: 'Provide between 1 and 1000 questions.' });
  }
  const requestedPaper = String(req.body?.paper || '').trim().toLowerCase();
  const requestedYear = String(req.body?.year || '').trim();
  const requestedSession = String(req.body?.session || '').trim().toLowerCase();

  try {
    const importedKeys = new Set(questions.map(normalizeDuplicateQuestion).filter(Boolean));
    const saved = await readSavedPaperIndex(questionSet);
    const papers = [];
    for (const entry of saved.values()) {
      let matched = 0;
      importedKeys.forEach(key => { if (entry.keys.has(key)) matched += 1; });
      const sameName = questionSet === 'previous_year'
        && requestedPaper
        && entry.paper.toLowerCase() === requestedPaper
        && entry.year === requestedYear
        && String(entry.session || '').toLowerCase() === requestedSession;
      if (matched || sameName) {
        papers.push({ paper: entry.paper, year: entry.year, session: entry.session || '', questions: entry.questions, matched, sameName: Boolean(sameName) });
      }
    }
    papers.sort((a, b) => b.matched - a.matched || Number(b.sameName) - Number(a.sameName));
    res.json({ questionSet, importedQuestions: importedKeys.size, papers });
  } catch (error) {
    res.status(500).json({ error: 'Failed to check for duplicate papers.', details: error.message });
  }
});

// Lightweight values used by the cascading dropdowns. This intentionally
// avoids downloading question text, options, solutions, and embedded images.
router.get('/facets', ...READ_ROLES, async (req, res) => {
  try {
    const user = await getEffectiveUser(req.user);
    const assigned = String(user?.role || '').toLowerCase() === 'admin'
      ? ''
      : canonicalSubject(user?.subject || 'All');

    const requestedSubject = canonicalSubject(req.query.subject || '');
    const subject = assigned && assigned !== 'All' ? assigned : requestedSubject;
    const questionSet = String(req.query.questionSet || '').trim().toLowerCase();
    const klass = ['grand_test', 'previous_year'].includes(questionSet)
      ? 'Full Syllabus'
      : String(req.query.klass || '').replace(/^class\s*/i, '').trim();
    // Paper-set chapters live in metadata, not in the chapter column.
    const chapter = isPaperQuestionSet(questionSet) ? '' : String(req.query.chapter || '').trim();
    const chapterList = new Set(isPaperQuestionSet(questionSet) ? [] : parseChapterList(req.query.chapters));
    // Paper-set concepts live in metadata too (see readPaperFacets).
    const concept = isPaperQuestionSet(questionSet) ? '' : String(req.query.concept || '').trim();
    const requestedType = String(req.query.qType || '').trim();
    const createdBy = String(req.query.createdBy || '').trim();

    const allRows = await readFacetRows(subject, klass);
    const unique = values => [...new Set(values.filter(Boolean))]
      .sort((a, b) => String(a).localeCompare(String(b)));

    const accessibleRows = assigned && assigned !== 'All'
      ? allRows.filter(row => canonicalSubject(row.subject) === assigned)
      : allRows;

    const normalizeFacetClass = value =>
      String(value || '').replace(/^class\s*/i, '').trim();

    const matchesContributor = row => {
      if (!createdBy) return true;

      if (isValidUuid(createdBy)) {
        return String(row.created_by || '') === createdBy;
      }

      return String(row.created_by_name || '').trim().toLowerCase() ===
        createdBy.toLowerCase();
    };

    // Build each dropdown from all OTHER active filters.
    // Therefore both selecting and deselecting a filter immediately narrows
    // or broadens the valid choices in the remaining dropdowns.
    // Grand Test / Previous Year rows only feed the dropdowns when that set
    // is selected; chapter-wise (default) dropdowns never include them.
    const isPaperRow = row => /^(class\s*)?full syllabus$/i.test(String(row.klass || '').trim());
    const matchesFacetRow = (row, ignore = '') => {
      if (!isPaperQuestionSet(questionSet) && isPaperRow(row)) return false;
      const isPreviousYear = String(row.chapter || '') === 'Previous Year Questions';
      if (questionSet === 'grand_test' && isPreviousYear) return false;
      if (questionSet === 'previous_year' && !isPreviousYear) return false;
      if (
        ignore !== 'subject' &&
        subject &&
        subject !== 'All' &&
        canonicalSubject(row.subject) !== subject
      ) return false;

      if (
        ignore !== 'klass' &&
        klass &&
        normalizeFacetClass(row.klass) !== klass
      ) return false;

      if (
        ignore !== 'chapter' &&
        chapter &&
        String(row.chapter || '') !== chapter
      ) return false;

      if (
        ignore !== 'chapter' &&
        chapterList.size &&
        !chapterList.has(String(row.chapter || ''))
      ) return false;

      if (
        ignore !== 'concept' &&
        concept &&
        String(row.topic || '') !== concept
      ) return false;

      if (
        ignore !== 'qType' &&
        requestedType &&
        normalizeQType(row.q_type) !== normalizeQType(requestedType)
      ) return false;

      if (
        ignore !== 'createdBy' &&
        createdBy &&
        !matchesContributor(row)
      ) return false;

      return true;
    };

    const subjectRows = accessibleRows.filter(
      row => matchesFacetRow(row, 'subject')
    );
    const classRows = accessibleRows.filter(
      row => matchesFacetRow(row, 'klass')
    );
    const chapterRows = accessibleRows.filter(
      row => matchesFacetRow(row, 'chapter')
    );
    const conceptRows = accessibleRows.filter(row => {
      if(!isPaperQuestionSet(questionSet) && isPaperRow(row)) return false;
      if(
        chapter &&
        String(row.chapter || '') !== chapter
      ){
        return false;
      }

      if(
        chapterList.size &&
        !chapterList.has(String(row.chapter || ''))
      ){
        return false;
      }

      return true;
    });

    const contributorRows = accessibleRows.filter(
      row => matchesFacetRow(row, 'createdBy')
    );

    const contributorUsers =
      await readFacetContributorUsers();

    const contributorIds = new Set(
      contributorRows
        .map(row => String(row.created_by || ''))
        .filter(Boolean)
    );
    const contributorNames = new Set(
      contributorRows
        .map(row => String(row.created_by_name || '').trim().toLowerCase())
        .filter(Boolean)
    );

    const contributors = (contributorUsers || [])
      .map(contributor => ({
        id: String(contributor.id || ''),
        name: String(contributor.name || '').trim(),
        role: String(contributor.role || '').toLowerCase(),
      }))
      .filter(contributor => contributor.id && contributor.name)
      .filter(contributor =>
        contributorIds.has(contributor.id) ||
        contributorNames.has(contributor.name.toLowerCase())
      )
      .sort((a, b) =>
        a.role.localeCompare(b.role) ||
        a.name.localeCompare(b.name)
      );

    res.json({
      subjects: assigned && assigned !== 'All'
        ? [assigned]
        : unique(
            subjectRows
              .map(row => canonicalSubject(row.subject))
              .filter(value => value !== 'General')
          ),

      classes: unique(
        classRows.map(row => normalizeFacetClass(row.klass))
      ),

      chapters: unique(
        chapterRows
          .map(row => row.chapter)
          .filter(value => value !== 'General')
      ),

      concepts: unique(
        conceptRows
          .map(row => row.topic)
          .filter(value => value !== 'General')
      ),

      // Preserve the portal's existing complete logical type list.
      // readFacetRows intentionally remains metadata-only for speed/egress.
      types: [
        'mcq_single',
        'assertion_reason',
        'match',
        'numerical',
        'true_false',
        'diagram_based',
        'statement_based'
      ],

      contributors,

      years: questionSet === 'previous_year'
        ? await readPreviousYearFacetYears(subject, req.query.exam)
        : [],

      // Grand Test / Previous Year only (added): Paper dropdown values and
      // the concepts stored in the selected papers' metadata.
      ...(isPaperQuestionSet(questionSet)
        ? await readPaperFacets(subject, questionSet, req.query)
        : { papers: [], paperConcepts: [] }),
    });
  } catch (error) {
    res.status(500).json({
      error: 'Failed to load question filters.',
      details: error.message
    });
  }
});

// â”€â”€ GET /api/questions?subject=X&qType=Y â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
router.get('/', ...READ_ROLES, async (req, res) => {
  try {
    const effectiveUser = await getEffectiveUser(req.user);
    const paged = req.query.paged === '1' || req.query.page !== undefined;
    const pageSize = Math.min(100, Math.max(10, Number.parseInt(req.query.pageSize, 10) || 25));
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const offset = paged
      ? (page - 1) * pageSize
      : Math.max(0, Number.parseInt(req.query.offset, 10) || 0);
    const limit = paged
      ? pageSize
      : Math.min(1000, Math.max(1, Number.parseInt(req.query.limit, 10) || 500));

    const listUserRole = String(effectiveUser?.role || 'viewer').toLowerCase();
    const listUserSubject = canonicalSubject(effectiveUser?.subject || 'All');
    const listSubject = listUserRole !== 'admin' && listUserSubject !== 'All'
      ? listUserSubject
      : canonicalSubject(req.query.subject || '');

    const readSources = ['grand_test', 'previous_year'].includes(String(req.query.questionSet || '').toLowerCase())
      ? questionReadSourcesFor(listSubject, 'Full Syllabus')
      : questionReadSourcesFor(listSubject, req.query.klass);
    const perSourceEnd = Math.max(0, offset + limit - 1);

    // Grand Test / Previous Year with a Class or Chapter filter: those values
    // live in the paper metadata, so read the (already narrowed) paper rows,
    // filter them in memory, then paginate. Every other request uses the
    // unchanged database-paginated path below.
    const paperFilters = paperSetMetadataFilters(req.query);
    if (paperFilters) {
      const PAPER_READ_PAGE = 1000;
      const paperRows = [];
      for (const questionClient of readSources) {
        for (let from = 0; ; from += PAPER_READ_PAGE) {
          let query = questionClient
            .from('questions')
            .select('*')
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
            .range(from, from + PAPER_READ_PAGE - 1);
          query = applySubjectFilter(query, effectiveUser, req.query.subject);
          query = applyQuestionFilters(query, req.query);
          const { data, error } = await query;
          if (error) throw error;
          paperRows.push(...(data || []));
          if (!data || data.length < PAPER_READ_PAGE) break;
        }
      }

      const seenPaperIds = new Set();
      const matchingPaperQuestions = paperRows
        .filter(row => {
          const id = String(row?.id || '');
          if (!id || seenPaperIds.has(id)) return false;
          seenPaperIds.add(id);
          return true;
        })
        .sort((a, b) => {
          const aTime = Date.parse(a?.created_at || '') || 0;
          const bTime = Date.parse(b?.created_at || '') || 0;
          if (aTime !== bTime) return bTime - aTime;
          return String(b?.id || '').localeCompare(String(a?.id || ''));
        })
        .map(row => toApi(row))
        .filter(question => matchesPaperSetMetadata(question, paperFilters));

      const paperTotal = matchingPaperQuestions.length;
      const paperQuestions = matchingPaperQuestions
        .slice(offset, offset + limit)
        .map((question, index) => ({
          ...question,
          mqpId: `MQP${Math.max(1, paperTotal - offset - index)}`,
        }));

      if (!paged) return res.json(paperQuestions);
      return res.json({
        items: paperQuestions,
        page,
        pageSize,
        total: paperTotal,
        totalPages: Math.max(1, Math.ceil(paperTotal / pageSize)),
      });
    }

    const sourceResults = await Promise.all(readSources.map(async questionClient => {
      let query = questionClient
        .from('questions')
        .select('*', { count: paged ? 'exact' : undefined })
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(0, perSourceEnd);

      query = applySubjectFilter(query, effectiveUser, req.query.subject);
      query = applyQuestionFilters(query, req.query);

      const { data, error, count } = await query;
      if (error) throw error;

      return {
        rows: data || [],
        count: Number(count) || 0,
      };
    }));

    const seenIds = new Set();
    const mergedRows = sourceResults
      .flatMap(result => result.rows)
      .filter(row => {
        const id = String(row?.id || '');
        if (!id || seenIds.has(id)) return false;
        seenIds.add(id);
        return true;
      })
      .sort((a, b) => {
        const aTime = Date.parse(a?.created_at || '') || 0;
        const bTime = Date.parse(b?.created_at || '') || 0;
        if (aTime !== bTime) return bTime - aTime;
        return String(b?.id || '').localeCompare(String(a?.id || ''));
      });

    const total = paged
      ? sourceResults.reduce((sum, result) => sum + result.count, 0)
      : mergedRows.length;

    // MQP numbering is computed from the current earliest-to-latest sequence.
    // The list remains newest-first, so the newest question has the largest
    // number. Deleting a question automatically closes the gap on reload.
    const questions = mergedRows
      .slice(offset, offset + limit)
      .map((row, index) => ({
        ...toApi(row),
        mqpId: `MQP${Math.max(1, total - offset - index)}`,
      }));

    if (!paged) return res.json(questions);

    res.json({
      items: questions,
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    });
  } catch (error) {
    res.status(500).json({
      error: 'Failed to fetch questions.',
      details: error.message,
    });
  }
});

// â”€â”€ POST /api/questions/duplicates â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
router.post('/duplicates', ...READ_ROLES, async (req, res) => {
  const questions = Array.isArray(req.body?.questions) ? req.body.questions : [];
  if (!questions.length || questions.length > 500) {
    return res.status(400).json({ error: 'Provide between 1 and 500 questions.' });
  }

  try {
    const index = await loadDuplicateQuestionCache();
    const duplicates = [];
    const seen = new Set();

    for (const candidate of questions) {
      const input = candidate && typeof candidate === 'object'
        ? candidate
        : { subject: '', klass: '', question: candidate };
      const key = duplicateScopeKey(input.subject, input.klass, input.question);
      const match = key ? index.get(key) : null;
      if (match && !seen.has(key)) {
        duplicates.push(match);
        seen.add(key);
      }
    }

    res.json({ duplicates });
  } catch (error) {
    res.status(500).json({ error: 'Failed to check duplicate questions.', details: error.message });
  }
});

// â”€â”€ GET /api/questions/:id â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
router.get('/:id', ...READ_ROLES, async (req, res) => {
  const effectiveUser = await getEffectiveUser(req.user);
  const { data, error } = await findQuestionById(req.params.id);

  if (error) {
    return res.status(500).json({ error: 'Failed to fetch question.', details: error.message });
  }

  if (!data) return res.status(404).json({ error: 'Question not found.' });
  if (!hasSubjectAccess(effectiveUser, data.subject)) {
    return res.status(403).json({ error: 'You do not have access to this subject.' });
  }
  res.json(toApi(data));
});

// â”€â”€ POST /api/questions â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
router.post('/', ...CREATE_ROLES, async (req, res) => {
  const payload = toDatabase(req.body);
  const effectiveUser = await getEffectiveUser(req.user);

  const examError = validateSubjectExams(payload);
  if (examError) return res.status(400).json({ error: examError });

  if (!hasSubjectAccess(effectiveUser, payload.subject)) {
    return res.status(403).json({ error: 'You can add questions only to your assigned subject.' });
  }

  // Inject ownership safely
  if (isValidUuid(req.user?.userId)) {
    payload.created_by = req.user.userId;
    payload.updated_by = req.user.userId;
  }
  payload.created_by_name = req.user?.name || '';
  payload.updated_by_name = req.user?.name || '';

  const createQuestionClient = questionClientFor(payload.subject, payload.klass);

  let { data, error } = await createQuestionClient
    .from('questions')
    .insert(payload)
    .select()
    .single();

  // Auto-fallback if database missing extended columns (e.g. statement1, assertion)
  if (error && (error.message.includes('column') || error.message.includes('schema') || error.code === 'PGRST204' || error.message.includes('statement1') || error.message.includes('assertion'))) {
    console.warn('Single insert missing extended columns, auto-stripping to basic legacy schema...');
    const legacyFields = legacyFieldsFor(payload);
    const basicPayload = sanitizeRecord(payload, legacyFields);
    let retry = await createQuestionClient
      .from('questions')
      .insert(basicPayload)
      .select()
      .single();
    if (retry.error && legacyFields === GRAND_TEST_LEGACY_FIELDS) {
      retry = await createQuestionClient
        .from('questions')
        .insert(sanitizeRecord(payload, BASIC_LEGACY_FIELDS))
        .select()
        .single();
    }
    data = retry.data;
    error = retry.error;
  }

  if (error) {
    return res.status(400).json({ error: 'Failed to create question: ' + error.message, details: error.message });
  }

  rememberDuplicateQuestions([data]);

  await recordQuestionActivity([data])
    .catch(err =>
      console.warn('Question activity tracking failed:', err.message)
    );

  await writeAuditLog({
    userId: isValidUuid(req.user?.userId) ? req.user.userId : null,
    userName: req.user?.name || 'User',
    action: 'CREATE_QUESTION', resourceType: 'question',
    resourceId: data.id,
    details: { subject: data.subject, qType: data.q_type, chapter: data.chapter },
  }).catch(err => console.warn('Audit log failed:', err.message));

  res.status(201).json(toApi(data));
});


// â”€â”€ POST /api/questions/batch â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
router.post('/batch', ...CREATE_ROLES, async (req, res) => {
  const items = req.body;
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'Payload must be a non-empty array of questions.' });
  }

  const userId = req.user.userId;
  const userName = req.user.name;
  const effectiveUser = await getEffectiveUser(req.user);

  const recordsToInsert = items.map(item => {
    const payload = toDatabase(item);
    if (isValidUuid(userId)) {
      payload.created_by = userId;
      payload.updated_by = userId;
    }
    payload.created_by_name = userName || '';
    payload.updated_by_name = userName || '';
    return sanitizeRecord(payload, CORE_FIELDS);
  });

  if (recordsToInsert.some(record => !hasSubjectAccess(effectiveUser, record.subject))) {
    return res.status(403).json({ error: 'The batch contains questions outside your assigned subject.' });
  }

  const invalidExamRecord = recordsToInsert.find(record => validateSubjectExams(record));
  if (invalidExamRecord) {
    return res.status(400).json({ error: validateSubjectExams(invalidExamRecord) });
  }

  // Keep normal imports to one database round-trip whenever possible. Supabase
  // comfortably accepts 500 rows per request, while the old size of 50 made a
  // 500-question import wait for ten sequential network round-trips.
  const chunkSize = 500;
  const insertedData = [];
  let lastErrorMessage = '';

  const destinationGroups = new Map();
  for (const record of recordsToInsert) {
    const client = questionClientFor(record.subject, record.klass);
    if (!destinationGroups.has(client)) destinationGroups.set(client, []);
    destinationGroups.get(client).push(record);
  }

  for (const [batchQuestionClient, destinationRecords] of destinationGroups) {
    for (let i = 0; i < destinationRecords.length; i += chunkSize) {
      let chunk = destinationRecords.slice(i, i + chunkSize);
      let { data, error } = await batchQuestionClient
        .from('questions')
        .insert(chunk)
        .select();

      // Auto-fallback if database schema does not have new extended columns yet
      if (error && (error.message.includes('column') || error.message.includes('schema') || error.code === 'PGRST204' || error.message.includes('statement1') || error.message.includes('assertion'))) {
        console.warn(`Database missing extended columns, auto-stripping to basic legacy schema...`);
        const includesGrandTest = chunk.some(record => record.source || record.year);
        const fallbackFields = includesGrandTest ? GRAND_TEST_LEGACY_FIELDS : BASIC_LEGACY_FIELDS;
        const basicChunk = chunk.map(r => sanitizeRecord(r, fallbackFields));
        let retry = await batchQuestionClient
          .from('questions')
          .insert(basicChunk)
          .select();
        if (retry.error && includesGrandTest) {
          retry = await batchQuestionClient
            .from('questions')
            .insert(chunk.map(r => sanitizeRecord(r, BASIC_LEGACY_FIELDS)))
            .select();
        }
        data = retry.data;
        error = retry.error;
      }

      if (error) {
        console.warn(`Batch chunk insert failed at offset ${i}:`, error.message);
        lastErrorMessage = error.message;

        // Sequential retry item by item, on the same destination database.
        for (const item of chunk) {
          let singleRetry = await batchQuestionClient
            .from('questions')
            .insert([item])
            .select();

          if (singleRetry.error) {
            const legacyFields = legacyFieldsFor(item);
            const basicItem = sanitizeRecord(item, legacyFields);
            singleRetry = await batchQuestionClient
              .from('questions')
              .insert([basicItem])
              .select();

            if (singleRetry.error && legacyFields === GRAND_TEST_LEGACY_FIELDS) {
              singleRetry = await batchQuestionClient
                .from('questions')
                .insert([sanitizeRecord(item, BASIC_LEGACY_FIELDS)])
                .select();
            }
          }

          if (singleRetry.error) {
            console.error(`Single item insert failed:`, singleRetry.error.message);
            lastErrorMessage = singleRetry.error.message;
          } else if (singleRetry.data && singleRetry.data.length) {
            insertedData.push(singleRetry.data[0]);
          }
        }
      } else if (data) {
        insertedData.push(...data);
      }
    }
  }
  if (insertedData.length === 0) {
    return res.status(400).json({
      error: 'Failed to insert questions into database: ' + (lastErrorMessage || 'Please check required fields and database schema.'),
      details: lastErrorMessage
    });
  }

  rememberDuplicateQuestions(insertedData);

  await recordQuestionActivity(insertedData)
    .catch(err =>
      console.warn('Question activity tracking failed:', err.message)
    );


  await writeAuditLog({
    userId: isValidUuid(userId) ? userId : null,
    userName: userName || 'User',
    action: 'BULK_CREATE_QUESTIONS', resourceType: 'question',
    resourceId: `batch_${insertedData.length}`,
    details: { totalImported: insertedData.length },
  }).catch(err => console.warn('Audit log failed:', err.message));

  res.status(201).json({
    success: true,
    count: insertedData.length,
    data: insertedData.map(toApi)
  });
});

// â”€â”€ PUT /api/questions/:id â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
router.put('/:id', ...EDIT_ROLES, async (req, res) => {
  const effectiveUser = await getEffectiveUser(req.user);
  const { data: existingQuestion, error: existingError, client: existingQuestionClient } = await findQuestionById(req.params.id);
  if (existingError) return res.status(500).json({ error: existingError.message });
  if (!existingQuestion) return res.status(404).json({ error: 'Question not found.' });

  // Admins, Adders, and Editors can edit the complete academic question
  // record. toDatabase intentionally excludes ownership and workflow fields.
  const payload = toDatabase(req.body);
  const examError = validateSubjectExams(payload);
  if (examError) return res.status(400).json({ error: examError });

  if (Object.keys(payload).length === 0) {
    return res.status(400).json({ error: 'No valid fields supplied.' });
  }

  const destinationSubject = payload.subject || existingQuestion.subject;
  const destinationKlass = payload.klass || existingQuestion.klass;
  const destinationClient = questionClientFor(destinationSubject, destinationKlass);
  if (destinationClient !== existingQuestionClient) {
    return res.status(400).json({ error: 'Changing a question across database shards is not allowed during migration.' });
  }

  if (!hasSubjectAccess(effectiveUser, existingQuestion.subject) ||
      (payload.subject && !hasSubjectAccess(effectiveUser, payload.subject))) {
    return res.status(403).json({ error: 'You can edit questions only in your assigned subject.' });
  }

  // Record who last edited safely
  if (isValidUuid(req.user?.userId)) {
    payload.updated_by = req.user.userId;
  }
  payload.updated_by_name = req.user?.name || '';

  let { data, error } = await existingQuestionClient
    .from('questions')
    .update(payload)
    .eq('id', req.params.id)
    .select()
    .maybeSingle();

  // Auto-fallback if database missing extended columns (e.g. statement1, assertion)
  if (error && (error.message.includes('column') || error.message.includes('schema') || error.code === 'PGRST204' || error.message.includes('statement1') || error.message.includes('assertion'))) {
    console.warn('Update question missing extended columns, auto-stripping to basic legacy schema...');
    const basicPayload = sanitizeRecord(payload, BASIC_LEGACY_FIELDS);
    const retry = await existingQuestionClient
      .from('questions')
      .update(basicPayload)
      .eq('id', req.params.id)
      .select()
      .maybeSingle();
    data = retry.data;
    error = retry.error;
  }

  if (error) {
    return res.status(400).json({ error: 'Failed to update question: ' + error.message, details: error.message });
  }
  if (!data) return res.status(404).json({ error: 'Question not found.' });

  await writeAuditLog({
    userId: isValidUuid(req.user?.userId) ? req.user.userId : null,
    userName: req.user?.name || 'User',
    action: 'UPDATE_QUESTION', resourceType: 'question',
    resourceId: req.params.id,
    details: { subject: data.subject, qType: data.q_type },
  }).catch(err => console.warn('Audit log failed:', err.message));

  // Notify original reviewer if an active/pending review is associated with this question
  try {
    let reviewerId = null;

    const { data: reviewNotif, error: reviewerLookupError } = await supabaseControl
      .from('notifications')
      .select('recipient_id, sender_id, sender_name, type')
      .eq('question_id', req.params.id)
      .in('type', ['question_review', 'question_updated'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (reviewerLookupError) throw reviewerLookupError;

    if (reviewNotif?.type === 'question_review' && reviewNotif.sender_id) {
      reviewerId = reviewNotif.sender_id;
    } else if (reviewNotif?.type === 'question_updated' && reviewNotif.recipient_id) {
      reviewerId = reviewNotif.recipient_id;
    } else if (existingQuestion.review_status === 'reviewed' && existingQuestion.reviewed_by) {
      reviewerId = existingQuestion.reviewed_by;
    }

    const { error: removeReviewNotificationError } = await supabaseControl
      .from('notifications')
      .delete()
      .eq('question_id', req.params.id)
      .eq('type', 'question_review');
    if (removeReviewNotificationError) {
      console.warn('Review notification cleanup warning:', removeReviewNotificationError.message);
    }

    if (reviewerId) {
      const updaterName = req.user?.name || 'Editor';
      const questionPreview = String(data.question || existingQuestion.question || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      const notifPayload = {
        recipient_id: reviewerId,
        sender_id: isValidUuid(req.user?.userId) ? req.user.userId : null,
        sender_name: updaterName,
        question_id: req.params.id,
        type: 'question_updated',
        title: 'Question Updated',
        message: `The question you reviewed has been updated by ${updaterName}. Please review the updated version.`,
        metadata: {
          chapter: data.chapter || existingQuestion.chapter || '',
          concept: data.topic || existingQuestion.topic || '',
          preview: questionPreview,
        },
      };

      let insertRes = await supabaseControl.from('notifications').insert(notifPayload).select('id').maybeSingle();
      if (insertRes.error && (insertRes.error.message.includes('recipient_id') || insertRes.error.message.includes('column'))) {
        delete notifPayload.recipient_id;
        notifPayload.user_id = reviewerId;
        insertRes = await supabaseControl.from('notifications').insert(notifPayload).select('id').maybeSingle();
      }
      if (insertRes.error) throw insertRes.error;
    }
  } catch (notifErr) {
    console.warn('Review update notification warning:', notifErr.message);
  }

  res.json(toApi(data));
});


// â”€â”€ DELETE /api/questions/:id â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
router.delete('/:id', ...DELETE_ROLES, async (req, res) => {
  const { data: existingQuestion, error: existingError, client: existingQuestionClient } = await findQuestionById(req.params.id);

  if (existingError) {
    return res.status(500).json({ error: 'Failed to locate question.', details: existingError.message });
  }
  if (!existingQuestion) return res.status(404).json({ error: 'Question not found.' });

  const { data, error } = await existingQuestionClient
    .from('questions')
    .delete()
    .eq('id', req.params.id)
    .select('id, subject, q_type')
    .maybeSingle();

  if (error) {
    return res.status(500).json({ error: 'Failed to delete question.', details: error.message });
  }
  if (!data) return res.status(404).json({ error: 'Question not found.' });

  await writeAuditLog({
    userId: isValidUuid(req.user?.userId) ? req.user.userId : null,
    userName: req.user?.name || 'User',
    action: 'DELETE_QUESTION', resourceType: 'question',
    resourceId: req.params.id,
    details: { subject: data.subject, qType: data.q_type },
  }).catch(err => console.warn('Audit log failed:', err.message));

  res.json({ success: true, deletedId: data.id });
});

module.exports = router;
