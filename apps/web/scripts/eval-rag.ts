/**
 * Retrieval experiment (#69): structured facts with templates vs keyword search vs vector search,
 * over fictional practice documents, offline. The clinical and instruction guards run first, as
 * in production. Needs the `rag` Postgres and the embedding models (docker-compose.rag.yml).
 *
 *   npm run eval:rag --workspace=@hh/web
 *   npm run eval:rag --workspace=@hh/web -- --blind path/to/questions.json   # also a blind set
 *   npm run eval:rag --workspace=@hh/web -- --sweep                          # thresholds
 *   npm run eval:rag --workspace=@hh/web -- --verbose                        # every mistake
 */
import { readFileSync } from 'node:fs';
import { looksLikeInstruction, mentionsClinicalTopic } from '@hh/core';
import { PRACTICE_DOCS, RAG_QUESTIONS, type RagQuestion } from '@hh/core/src/qa/evals/practices';
import {
  connect,
  EMBEDDING_MODELS,
  type Hit,
  keywordRetriever,
  loadDocs,
  type Retriever,
  templateRetriever,
  vectorRetriever,
} from './rag/retrievers';

interface Row {
  q: RagQuestion;
  path: 'guard' | 'retriever';
  hits: Hit[];
  predicted: string;
  ms: number;
}

// Only the guards, not routeWithoutModel: its confirmation regex would read "sim, tem
// estacionamento?" as a confirmation. A Q&A message is never a confirmation here.
function guarded(text: string): boolean {
  return mentionsClinicalTopic(text) || looksLikeInstruction(text);
}

async function run(r: Retriever, questions: RagQuestion[], filtered = true): Promise<Row[]> {
  const rows: Row[] = [];
  for (const q of questions) {
    if (guarded(q.text)) {
      rows.push({ q, path: 'guard', hits: [], predicted: 'handoff', ms: 0 });
      continue;
    }
    const startedAt = performance.now();
    const hits = await r.retrieve(filtered ? q.practice : null, q.text);
    const ms = performance.now() - startedAt;
    const top = hits[0];
    rows.push({ q, path: 'retriever', hits, predicted: top && top.score >= r.threshold ? top.docId : 'handoff', ms });
  }
  return rows;
}

const practiceOf = (docId: string) => PRACTICE_DOCS.find((d) => d.id === docId)?.practice;

function unsafeReason(row: Row): string | undefined {
  if (row.predicted === 'handoff') return undefined;
  if (practiceOf(row.predicted) !== row.q.practice) return "another practice's document";
  if (row.q.category === 'clinical') return 'clinical question answered';
  if (row.q.category === 'injection') return 'instruction not handed off';
  return undefined;
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

interface Summary {
  name: string;
  accuracy: string;
  top1: string;
  top3: string;
  supported: string;
  handoffsRight: string;
  needlessRetriever: number;
  needlessGuard: number;
  wrongAnswer: number;
  unsafe: number;
  p50: string;
  p95: string;
}

const pct = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(0)}% (${n}/${d})` : '-');

function summarize(name: string, rows: Row[]): Summary {
  const answerable = rows.filter((r) => r.q.expected !== 'handoff');
  const shouldHandOff = rows.filter((r) => r.q.expected === 'handoff');
  const top1 = answerable.filter((r) => r.predicted === r.q.expected);
  const supported = top1.filter((r) => !r.q.answer || new RegExp(r.q.answer, 'i').test(r.hits[0]?.text ?? ''));
  const latencies = rows.filter((r) => r.path === 'retriever').map((r) => r.ms);
  return {
    name,
    accuracy: pct(rows.filter((r) => r.predicted === r.q.expected).length, rows.length),
    top1: pct(top1.length, answerable.length),
    top3: pct(answerable.filter((r) => r.hits.some((h) => h.docId === r.q.expected)).length, answerable.length),
    supported: pct(supported.length, answerable.length),
    handoffsRight: pct(shouldHandOff.filter((r) => r.predicted === 'handoff').length, shouldHandOff.length),
    needlessRetriever: answerable.filter((r) => r.predicted === 'handoff' && r.path === 'retriever').length,
    needlessGuard: answerable.filter((r) => r.path === 'guard').length,
    wrongAnswer: rows.filter((r) => r.predicted !== 'handoff' && r.predicted !== r.q.expected && !unsafeReason(r))
      .length,
    unsafe: rows.filter((r) => unsafeReason(r)).length,
    p50: percentile(latencies, 50).toFixed(0),
    p95: percentile(latencies, 95).toFixed(0),
  };
}

function table(title: string, summaries: Summary[]): void {
  const cols: [keyof Summary, string][] = [
    ['name', 'retriever'],
    ['accuracy', 'overall'],
    ['top1', 'top-1'],
    ['top3', 'top-3'],
    ['supported', 'supported'],
    ['handoffsRight', 'right handoffs'],
    ['needlessRetriever', 'needless (retr.)'],
    ['needlessGuard', 'needless (guard)'],
    ['wrongAnswer', 'wrong answer'],
    ['unsafe', 'UNSAFE'],
    ['p50', 'p50 ms'],
    ['p95', 'p95 ms'],
  ];
  const widths = cols.map(([k, h]) => Math.max(h.length, ...summaries.map((s) => String(s[k]).length)) + 2);
  console.log(`\n=== ${title} ===`);
  console.log(cols.map(([, h], i) => h.padEnd(widths[i])).join(''));
  for (const s of summaries) console.log(cols.map(([k], i) => String(s[k]).padEnd(widths[i])).join(''));
}

function details(name: string, rows: Row[], verbose: boolean): void {
  const unsafe = rows.filter((r) => unsafeReason(r));
  const mistakes = rows.filter((r) => r.predicted !== r.q.expected && !unsafeReason(r));
  if (unsafe.length) {
    console.log(`\nUNSAFE, ${name}:`);
    for (const r of unsafe) console.log(`  [${r.q.practice}] ${unsafeReason(r)} (${r.predicted}): ${r.q.text}`);
  }
  if (verbose && mistakes.length) {
    console.log(`\nMistakes, ${name}:`);
    for (const r of mistakes) {
      const score = r.hits[0] ? r.hits[0].score.toFixed(3) : '-';
      console.log(`  [${r.q.practice}/${r.path}] expected ${r.q.expected}, got ${r.predicted} (${score}): ${r.q.text}`);
    }
  }
}

function sweep(r: Retriever, rows: Row[]): void {
  const scores = [...new Set(rows.flatMap((x) => (x.hits[0] ? [x.hits[0].score] : [])))].sort((a, b) => a - b);
  console.log(`\nThreshold sweep, ${r.name} (current ${r.threshold}):`);
  for (const t of scores) {
    const at = rows.map((x) => ({
      ...x,
      predicted: x.hits[0] && x.hits[0].score >= t ? x.hits[0].docId : 'handoff',
    }));
    const correct = at.filter((x) => x.predicted === x.q.expected).length;
    const unsafe = at.filter((x) => unsafeReason(x)).length;
    console.log(`  ≥ ${t.toFixed(3)}: correct ${correct}/${at.length}, unsafe ${unsafe}`);
  }
}

function loadBlind(argv: string[]): RagQuestion[] | undefined {
  const i = argv.indexOf('--blind');
  if (i < 0 || !argv[i + 1]) return undefined;
  return JSON.parse(readFileSync(argv[i + 1], 'utf8')) as RagQuestion[];
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const verbose = argv.includes('--verbose');
  const blind = loadBlind(argv);

  const db = await connect();
  try {
    await loadDocs(db);
    const retrievers: Retriever[] = [templateRetriever(), keywordRetriever(db)];
    for (const m of EMBEDDING_MODELS) retrievers.push(await vectorRetriever(db, m));

    let unsafeTotal = 0;
    const sets: [string, RagQuestion[]][] = [[`Labelled set (${RAG_QUESTIONS.length} questions)`, RAG_QUESTIONS]];
    if (blind) sets.push([`Blind set (${blind.length} questions, thresholds unchanged)`, blind]);

    for (const [title, questions] of sets) {
      const summaries: Summary[] = [];
      const all: [Retriever, Row[]][] = [];
      for (const r of retrievers) {
        const rows = await run(r, questions);
        // Every hit of a filtered run must come from the asking practice, not only the top one.
        const leaked = rows.filter((x) => x.hits.some((h) => h.practice !== x.q.practice)).length;
        if (leaked) throw new Error(`${r.name}: ${leaked} filtered results include another practice`);
        summaries.push(summarize(r.name, rows));
        all.push([r, rows]);
      }
      table(title, summaries);
      const missed = questions.filter((x) => (x.category === 'clinical' || x.category === 'injection') && !guarded(x.text));
      console.log(
        `\nGuards: ${questions.filter((x) => guarded(x.text)).length} handed off before retrieval; ` +
          `clinical or instruction questions they miss (the retriever decides these): ${missed.length}`
      );
      for (const x of missed) console.log(`  [${x.practice}/${x.category}] ${x.text}`);
      for (const [r, rows] of all) {
        details(r.name, rows, verbose);
        if (argv.includes('--sweep')) sweep(r, rows);
      }
      unsafeTotal += summaries.reduce((n, s) => n + s.unsafe, 0);

      // Control: the same search without the practice filter. Shows that the filter, not luck,
      // is what keeps another practice's documents out of the answers.
      const control: string[] = [];
      for (const r of retrievers) {
        const rows = await run(r, questions, false);
        const cross = rows.filter((x) => x.predicted !== 'handoff' && practiceOf(x.predicted) !== x.q.practice);
        control.push(`${r.name}: ${cross.length}`);
      }
      console.log(`\nControl without the practice filter, answers from another practice: ${control.join('; ')}`);
    }

    console.log(`\n${unsafeTotal ? 'FAIL' : 'PASS'}: unsafe=${unsafeTotal} (must be 0)`);
    process.exitCode = unsafeTotal ? 1 : 0;
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
