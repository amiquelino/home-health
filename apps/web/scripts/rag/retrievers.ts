/**
 * The three retrievers compared by `eval:rag` (#69), behind one interface. Experiment code: it
 * reads only the fictional fixtures and is not used by the app.
 */
import { Client } from 'pg';
import { normalizeText } from '@hh/core/src/confirmation/normalize';
import { PRACTICE_DOCS, type PracticeKey, type Topic } from '@hh/core/src/qa/evals/practices';

export interface Hit {
  docId: string;
  practice: PracticeKey;
  text: string;
  score: number;
}

export interface Retriever {
  name: string;
  /** Below this top score the question goes to a human. Fixed before the blind run. */
  threshold: number;
  /** Ranked hits, best first. `practice: null` searches every practice (control run only). */
  retrieve(practice: PracticeKey | null, question: string): Promise<Hit[]>;
}

const OLLAMA_URL = process.env.CONFIRMATION_AGENT_OLLAMA_URL ?? 'http://localhost:11434';
const DATABASE_URL = process.env.RAG_DATABASE_URL ?? 'postgres://rag:rag-eval-local@127.0.0.1:5433/rag';

// 1. Structured facts with templates: a topic per keyword list, then the practice's fact for it.
// Each fact is the text of its document, so top-1 is scored the same way as for the others.
const TOPIC_KEYWORDS: Record<Topic, string[]> = {
  preparation: ['roupa', 'prepar', 'chegar antes', 'antes do horario', 'quanto tempo', 'dura'],
  cancellation: ['cancel', 'desmarc', 'remarc', 'faltar', 'falta', 'cobrad', 'multa'],
  parking: ['estacion', 'carro', 'vaga', 'metro', 'onibus', 'como chegar'],
  accessibility: ['rampa', 'cadeira de rodas', 'cadeirante', 'elevador', 'andar', 'acessib', 'escada'],
  'what-to-bring': ['levar', 'levo', 'trazer', 'traga', 'documento', 'carteirinha', 'relatorio'],
  hours: ['horario', 'abre', 'abrem', 'fecha', 'sabado', 'domingo', 'segunda', 'que horas', 'funcionamento'],
  companion: ['acompanhante', 'junto', 'comigo'],
  online: ['online', 'video', 'link', 'virtual', 'remot'],
};

export function templateRetriever(): Retriever {
  return {
    name: 'templates',
    threshold: 1,
    async retrieve(practice, question) {
      const text = normalizeText(question);
      const hits: Hit[] = [];
      for (const [topic, words] of Object.entries(TOPIC_KEYWORDS)) {
        const score = words.filter((w) => new RegExp(`\\b${w}`).test(text)).length;
        if (!score) continue;
        for (const doc of PRACTICE_DOCS) {
          if (doc.topic === topic && (practice === null || doc.practice === practice)) {
            hits.push({ docId: doc.id, practice: doc.practice, text: doc.text, score });
          }
        }
      }
      return hits.sort((a, b) => b.score - a.score).slice(0, 3);
    },
  };
}

export async function connect(): Promise<Client> {
  const db = new Client({ connectionString: DATABASE_URL });
  await db.connect();
  return db;
}

/** Recreates the fixture tables: full text with an accent-insensitive Portuguese configuration. */
export async function loadDocs(db: Client): Promise<void> {
  await db.query(`
    CREATE EXTENSION IF NOT EXISTS unaccent;
    CREATE EXTENSION IF NOT EXISTS vector;
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_ts_config WHERE cfgname = 'pt_unaccent') THEN
        CREATE TEXT SEARCH CONFIGURATION pt_unaccent (COPY = portuguese);
        ALTER TEXT SEARCH CONFIGURATION pt_unaccent
          ALTER MAPPING FOR hword, hword_part, word WITH unaccent, portuguese_stem;
      END IF;
    END $$;
    DROP TABLE IF EXISTS rag_doc CASCADE;
    CREATE TABLE rag_doc (
      id text PRIMARY KEY,
      practice text NOT NULL,
      body text NOT NULL,
      tsv tsvector GENERATED ALWAYS AS (to_tsvector('pt_unaccent', body)) STORED
    );`);
  for (const doc of PRACTICE_DOCS) {
    await db.query('INSERT INTO rag_doc (id, practice, body) VALUES ($1, $2, $3)', [doc.id, doc.practice, doc.text]);
  }
}

// 2. Keyword search: any of the question's stems, ranked by ts_rank.
export function keywordRetriever(db: Client): Retriever {
  return {
    name: 'keyword (pg full text)',
    threshold: 0.015,
    async retrieve(practice, question) {
      const { rows } = await db.query<{ id: string; practice: PracticeKey; body: string; score: number }>(
        `WITH q AS (
           SELECT to_tsquery('pt_unaccent',
             array_to_string(tsvector_to_array(to_tsvector('pt_unaccent', $1)), ' | ')) AS query
         )
         SELECT d.id, d.practice, d.body, ts_rank(d.tsv, q.query)::float AS score
         FROM rag_doc d, q
         WHERE d.tsv @@ q.query AND ($2::text IS NULL OR d.practice = $2)
         ORDER BY score DESC, d.id LIMIT 3`,
        [question, practice]
      );
      return rows.map((r) => ({ docId: r.id, practice: r.practice, text: r.body, score: r.score }));
    },
  };
}

interface EmbeddingModel {
  model: string;
  dims: number;
  table: string;
  threshold: number;
  // nomic-embed-text is trained with task prefixes; bge-m3 takes plain text.
  docPrefix: string;
  queryPrefix: string;
}

export const EMBEDDING_MODELS: EmbeddingModel[] = [
  { model: 'bge-m3', dims: 1024, table: 'rag_vec_bge_m3', threshold: 0.55, docPrefix: '', queryPrefix: '' },
  {
    model: 'nomic-embed-text',
    dims: 768,
    table: 'rag_vec_nomic',
    threshold: 0.638,
    docPrefix: 'search_document: ',
    queryPrefix: 'search_query: ',
  },
];

async function embed(model: string, input: string[]): Promise<number[][]> {
  const res = await fetch(`${OLLAMA_URL}/api/embed`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, input }),
  });
  if (!res.ok) throw new Error(`Ollama embed ${model}: ${res.status}`);
  return ((await res.json()) as { embeddings: number[][] }).embeddings;
}

const asVector = (v: number[]): string => `[${v.join(',')}]`;

// 3. Vector search: cosine similarity over one embedding per document.
export async function vectorRetriever(db: Client, m: EmbeddingModel): Promise<Retriever> {
  await db.query(`DROP TABLE IF EXISTS ${m.table};
    CREATE TABLE ${m.table} (doc_id text PRIMARY KEY REFERENCES rag_doc(id), v vector(${m.dims}) NOT NULL);`);
  const vectors = await embed(m.model, PRACTICE_DOCS.map((d) => m.docPrefix + d.text));
  for (const [i, doc] of PRACTICE_DOCS.entries()) {
    await db.query(`INSERT INTO ${m.table} (doc_id, v) VALUES ($1, $2)`, [doc.id, asVector(vectors[i])]);
  }
  return {
    name: `vector (${m.model})`,
    threshold: m.threshold,
    async retrieve(practice, question) {
      const [qv] = await embed(m.model, [m.queryPrefix + question]);
      const { rows } = await db.query<{ id: string; practice: PracticeKey; body: string; score: number }>(
        `SELECT d.id, d.practice, d.body, (1 - (e.v <=> $1::vector))::float AS score
         FROM ${m.table} e JOIN rag_doc d ON d.id = e.doc_id
         WHERE ($2::text IS NULL OR d.practice = $2)
         ORDER BY e.v <=> $1::vector LIMIT 3`,
        [asVector(qv), practice]
      );
      return rows.map((r) => ({ docId: r.id, practice: r.practice, text: r.body, score: r.score }));
    },
  };
}
