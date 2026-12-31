import type { DaemonDatabase, ReadSql, SchemaModule, WriteSql } from "../../../database/index.js";
import { foldedWords, foldText } from "./fold.js";
import { buildSnippet, typoAlternatives, type Snippet } from "./query.js";

/**
 * The search index's own database file. Everything in it is rebuilt from `paseo.db`, so a file
 * that cannot be opened is deleted and built again.
 *
 * `message_search_docs` holds one row per indexed message: its searchable text (what chat find
 * searches: prompt text, a reply's rendered text blocks) and where it sits in its agent's history.
 * `host` is empty for this daemon's own chats, and the source's serverId for a copy another host
 * pushed (see `copies.ts`).
 * `message_search_fts` is a trigram index of the folded text, keyed by the doc's id, so any part of
 * a word of three or more characters matches. `message_search_words` lists the folded words seen,
 * for typo matching; words of messages that went away stay listed and match nothing.
 * `message_search_scopes` is how far each agent's history is indexed. `message_search_backfill`
 * records each old chat whose provider history was read in, so it is never read twice.
 * `message_search_copy_chats` holds a copied chat's own fields (title, project, labels...), which
 * this host has no record of.
 */
const SCHEMA_V1 = `
CREATE TABLE message_search_docs (
  id INTEGER PRIMARY KEY,
  host TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  seq_start INTEGER NOT NULL,
  seq_end INTEGER NOT NULL,
  role TEXT NOT NULL,
  at TEXT NOT NULL,
  text TEXT NOT NULL
);
CREATE UNIQUE INDEX message_search_docs_row ON message_search_docs (host, agent_id, seq_start);
CREATE VIRTUAL TABLE message_search_fts USING fts5(folded, tokenize = 'trigram');
CREATE TABLE message_search_words (word TEXT PRIMARY KEY) WITHOUT ROWID;
CREATE TABLE message_search_scopes (
  host TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  epoch TEXT NOT NULL,
  retirement_count INTEGER NOT NULL,
  synced_seq INTEGER NOT NULL,
  target_seq INTEGER NOT NULL,
  cursor INTEGER NOT NULL,
  PRIMARY KEY (host, agent_id)
);
CREATE TABLE message_search_backfill (
  agent_id TEXT PRIMARY KEY,
  outcome TEXT NOT NULL,
  at TEXT NOT NULL
);
`;

const SCHEMA_V2 = `
CREATE TABLE message_search_copy_chats (
  host TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  hash TEXT NOT NULL,
  chat TEXT NOT NULL,
  PRIMARY KEY (host, agent_id)
);
`;

export const messageSearchSchema: SchemaModule = {
  name: "message_search",
  migrations: [{ up: (sql) => sql.exec(SCHEMA_V1) }, { up: (sql) => sql.exec(SCHEMA_V2) }],
};

/** This daemon's own chats. */
export const LOCAL_HOST = "";

export interface IndexedScope {
  agentId: string;
  epoch: string;
  retirementCount: number;
  /** Every source event before this seq is indexed. */
  syncedSeq: number;
  /** The history's next seq when the pass in progress started; equal to syncedSeq when idle. */
  targetSeq: number;
  /** The last message the pass in progress indexed, or -1. */
  cursor: number;
}

export interface IndexedMessage {
  seqStart: number;
  seqEnd: number;
  role: "user" | "assistant";
  at: string;
  text: string;
}

/** A copied chat's own fields, as its host sent them. */
export interface CopiedChat {
  agentId: string;
  title: string | null;
  provider: string;
  status: string;
  archivedAt: string | null;
  workspaceId: string | null;
  workspaceName: string | null;
  projectId: string | null;
  projectName: string | null;
  labels: Record<string, string>;
  hash: string;
}

export interface DocFilter {
  role?: "user" | "assistant";
  since?: string;
  until?: string;
}

export interface AgentMatches {
  agentId: string;
  count: number;
  latestAt: string;
}

export interface BestHit {
  seqEnd: number;
  role: "user" | "assistant";
  at: string;
  epoch: string;
  retirementCount: number;
  snippet: Snippet;
}

/** A compiled query: an FTS5 expression for terms the trigram index holds, and short terms. */
export interface CompiledQuery {
  match: string | null;
  /** Folded terms under three characters, matched by scanning. */
  contains: string[];
}

export class MessageSearchStore {
  // Not a parameter property: the search thread of a source run only strips types.
  private readonly database: DaemonDatabase;

  constructor(database: DaemonDatabase) {
    this.database = database;
  }

  scopes(host: string = LOCAL_HOST): Map<string, IndexedScope> {
    return this.database.read(
      (sql) =>
        new Map(
          sql
            .all<{
              agent_id: string;
              epoch: string;
              retirement_count: number;
              synced_seq: number;
              target_seq: number;
              cursor: number;
            }>(
              "SELECT agent_id, epoch, retirement_count, synced_seq, target_seq, cursor " +
                "FROM message_search_scopes WHERE host = ?",
              host,
            )
            .map((row) => [
              row.agent_id,
              {
                agentId: row.agent_id,
                epoch: row.epoch,
                retirementCount: row.retirement_count,
                syncedSeq: row.synced_seq,
                targetSeq: row.target_seq,
                cursor: row.cursor,
              },
            ]),
        ),
    );
  }

  /** Drops an agent's messages and its progress, and for a copy, the chat's fields. */
  removeAgent(agentId: string, host: string = LOCAL_HOST): void {
    this.database.write((sql) => {
      deleteAgentDocs(sql, host, agentId);
      sql.run("DELETE FROM message_search_scopes WHERE host = ? AND agent_id = ?", host, agentId);
      sql.run(
        "DELETE FROM message_search_copy_chats WHERE host = ? AND agent_id = ?",
        host,
        agentId,
      );
    });
  }

  /** Saves a batch of messages and the progress they bring, in one transaction. */
  saveBatch(input: {
    host?: string;
    scope: IndexedScope;
    /** Start over: the history was replaced or rewound. */
    reset: boolean;
    messages: readonly IndexedMessage[];
  }): void {
    const host = input.host ?? LOCAL_HOST;
    this.database.write((sql) => {
      if (input.reset) deleteAgentDocs(sql, host, input.scope.agentId);
      for (const message of input.messages) upsertDoc(sql, host, input.scope.agentId, message);
      sql.run(
        "INSERT INTO message_search_scopes " +
          "(host, agent_id, epoch, retirement_count, synced_seq, target_seq, cursor) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (host, agent_id) DO UPDATE SET " +
          "epoch = excluded.epoch, retirement_count = excluded.retirement_count, " +
          "synced_seq = excluded.synced_seq, target_seq = excluded.target_seq, " +
          "cursor = excluded.cursor",
        host,
        input.scope.agentId,
        input.scope.epoch,
        input.scope.retirementCount,
        input.scope.syncedSeq,
        input.scope.targetSeq,
        input.scope.cursor,
      );
    });
  }

  /**
   * This host's own indexed messages of one agent that changed at `sinceSeq` or later, after
   * `afterSeqStart`, in order: the same rows the timeline would give the indexer.
   */
  localMessages(
    agentId: string,
    input: { sinceSeq: number; afterSeqStart: number; limit: number },
  ): IndexedMessage[] {
    return this.database.read((sql) =>
      sql
        .all<{ seq_start: number; seq_end: number; role: string; at: string; text: string }>(
          "SELECT seq_start, seq_end, role, at, text FROM message_search_docs " +
            "WHERE host = ? AND agent_id = ? AND seq_end >= ? AND seq_start > ? " +
            "ORDER BY seq_start LIMIT ?",
          LOCAL_HOST,
          agentId,
          input.sinceSeq,
          input.afterSeqStart,
          input.limit,
        )
        .map((row) => ({
          seqStart: row.seq_start,
          seqEnd: row.seq_end,
          role: row.role === "user" ? "user" : "assistant",
          at: row.at,
          text: row.text,
        })),
    );
  }

  copiedChats(host: string): Map<string, CopiedChat> {
    return this.database.read(
      (sql) =>
        new Map(
          sql
            .all<{ chat: string }>(
              "SELECT chat FROM message_search_copy_chats WHERE host = ?",
              host,
            )
            .map((row) => {
              const chat = JSON.parse(row.chat) as CopiedChat;
              return [chat.agentId, chat];
            }),
        ),
    );
  }

  saveCopiedChats(host: string, chats: readonly CopiedChat[]): void {
    if (chats.length === 0) return;
    this.database.write((sql) => {
      for (const chat of chats) {
        sql.run(
          "INSERT INTO message_search_copy_chats (host, agent_id, hash, chat) VALUES (?, ?, ?, ?) " +
            "ON CONFLICT (host, agent_id) DO UPDATE SET hash = excluded.hash, chat = excluded.chat",
          host,
          chat.agentId,
          chat.hash,
          JSON.stringify(chat),
        );
      }
    });
  }

  /** The index file's size, without the WAL, which checkpoints keep small. */
  sizeBytes(): number {
    return this.database.read(
      (sql) =>
        sql.get<{ bytes: number }>(
          "SELECT page_count * page_size AS bytes FROM pragma_page_count(), pragma_page_size()",
        )!.bytes,
    );
  }

  backfilled(): Set<string> {
    return this.database.read(
      (sql) =>
        new Set(
          sql
            .all<{ agent_id: string }>("SELECT agent_id FROM message_search_backfill")
            .map((row) => row.agent_id),
        ),
    );
  }

  recordBackfill(agentId: string, outcome: "imported" | "failed"): void {
    this.database.write((sql) =>
      sql.run(
        "INSERT INTO message_search_backfill (agent_id, outcome, at) VALUES (?, ?, ?) " +
          "ON CONFLICT (agent_id) DO UPDATE SET outcome = excluded.outcome, at = excluded.at",
        agentId,
        outcome,
        new Date().toISOString(),
      ),
    );
  }
}

/**
 * The queries of a search. Each reads the whole index, so they run on a thread of their own (see
 * `search-thread.ts`), and each is one statement, so it sees one state of the index.
 */
export class MessageSearchQueries {
  private readonly sql: Pick<ReadSql, "get" | "all">;

  constructor(sql: Pick<ReadSql, "get" | "all">) {
    this.sql = sql;
  }

  /** Agents of `host` with a match, newest match first. */
  matchAgents(query: CompiledQuery, filter: DocFilter, host: string): AgentMatches[] {
    const where = whereClause(host, query, filter);
    return this.sql
      .all<{ agent_id: string; count: number; latest_at: string }>(
        "SELECT d.agent_id, COUNT(*) AS count, MAX(d.at) AS latest_at " +
          "FROM message_search_fts JOIN message_search_docs d ON d.id = message_search_fts.rowid " +
          `WHERE ${where.sql} GROUP BY d.agent_id ORDER BY latest_at DESC, d.agent_id`,
        ...where.params,
      )
      .map((row) => ({ agentId: row.agent_id, count: row.count, latestAt: row.latest_at }));
  }

  /**
   * The best matching message of each agent: highest rank, newest among equals. One query for all
   * of them, since ranking reads every match in the index, however few agents are asked for. It
   * reads each history's epoch too, so a hit's seq and its epoch are one state of the history.
   * `needles` are the folded terms the snippet marks.
   */
  bestHits(input: {
    agentIds: readonly string[];
    query: CompiledQuery;
    filter: DocFilter;
    host: string;
    needles: readonly string[];
  }): Map<string, BestHit> {
    const { query } = input;
    const where = whereClause(input.host, query, input.filter);
    const order = query.match ? "message_search_fts.rank, d.at DESC" : "d.at DESC";
    const best =
      `SELECT d.id, ROW_NUMBER() OVER (PARTITION BY d.agent_id ORDER BY ${order}) AS place ` +
      "FROM message_search_fts JOIN message_search_docs d ON d.id = message_search_fts.rowid " +
      `WHERE ${where.sql} AND d.agent_id IN (SELECT value FROM json_each(?))`;
    return new Map(
      this.sql
        .all<{
          agent_id: string;
          seq_end: number;
          role: string;
          at: string;
          text: string;
          epoch: string;
          retirement_count: number;
        }>(
          "SELECT d.agent_id, d.seq_end, d.role, d.at, d.text, s.epoch, s.retirement_count " +
            "FROM message_search_docs d JOIN message_search_scopes s USING (host, agent_id) " +
            `WHERE d.id IN (SELECT id FROM (${best}) WHERE place = 1)`,
          ...where.params,
          JSON.stringify(input.agentIds),
        )
        .map((row) => [
          row.agent_id,
          {
            seqEnd: row.seq_end,
            role: row.role === "user" ? "user" : "assistant",
            at: row.at,
            epoch: row.epoch,
            retirementCount: row.retirement_count,
            snippet: buildSnippet(row.text, input.needles),
          },
        ]),
    );
  }

  /** The indexed words each term could be a typo of. */
  typoAlternatives(terms: readonly string[]): Map<string, string[]> {
    return typoAlternatives(terms, () => {
      // One text, not a row per word: node:sqlite takes ten times as long to make the rows.
      const row = this.sql.get<{ words: string | null }>(
        "SELECT group_concat(word, ' ') AS words " +
          "FROM (SELECT word FROM message_search_words ORDER BY word)",
      );
      return eachWord(row?.words ?? "");
    });
  }
}

/** Word by word: a list of them all would take several times the memory of the text. */
function* eachWord(text: string): Generator<string> {
  let start = 0;
  while (start < text.length) {
    const space = text.indexOf(" ", start);
    const end = space === -1 ? text.length : space;
    yield text.slice(start, end);
    start = end + 1;
  }
}

function deleteAgentDocs(sql: WriteSql, host: string, agentId: string): void {
  sql.run(
    "DELETE FROM message_search_fts WHERE rowid IN " +
      "(SELECT id FROM message_search_docs WHERE host = ? AND agent_id = ?)",
    host,
    agentId,
  );
  sql.run("DELETE FROM message_search_docs WHERE host = ? AND agent_id = ?", host, agentId);
}

function upsertDoc(sql: WriteSql, host: string, agentId: string, message: IndexedMessage): void {
  const existing = sql.get<{ id: number; text: string }>(
    "SELECT id, text FROM message_search_docs WHERE host = ? AND agent_id = ? AND seq_start = ?",
    host,
    agentId,
    message.seqStart,
  );
  const folded = foldText(message.text);
  if (existing) {
    sql.run(
      "UPDATE message_search_docs SET seq_end = ?, role = ?, at = ?, text = ? WHERE id = ?",
      message.seqEnd,
      message.role,
      message.at,
      message.text,
      existing.id,
    );
    if (existing.text === message.text) return;
    sql.run("DELETE FROM message_search_fts WHERE rowid = ?", existing.id);
    sql.run("INSERT INTO message_search_fts (rowid, folded) VALUES (?, ?)", existing.id, folded);
  } else {
    const inserted = sql.get<{ id: number }>(
      "INSERT INTO message_search_docs (host, agent_id, seq_start, seq_end, role, at, text) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id",
      host,
      agentId,
      message.seqStart,
      message.seqEnd,
      message.role,
      message.at,
      message.text,
    )!;
    sql.run("INSERT INTO message_search_fts (rowid, folded) VALUES (?, ?)", inserted.id, folded);
  }
  for (const word of foldedWords(folded)) {
    sql.run("INSERT OR IGNORE INTO message_search_words (word) VALUES (?)", word);
  }
}

function whereClause(
  host: string,
  query: CompiledQuery,
  filter: DocFilter,
): { sql: string; params: (string | number)[] } {
  const clauses = ["d.host = ?"];
  const params: (string | number)[] = [host];
  if (query.match) {
    clauses.push("message_search_fts MATCH ?");
    params.push(query.match);
  }
  for (const term of query.contains) {
    clauses.push("instr(message_search_fts.folded, ?) > 0");
    params.push(term);
  }
  if (filter.role) {
    clauses.push("d.role = ?");
    params.push(filter.role);
  }
  if (filter.since) {
    clauses.push("d.at >= ?");
    params.push(filter.since);
  }
  if (filter.until) {
    clauses.push("d.at < ?");
    params.push(filter.until);
  }
  return { sql: clauses.join(" AND "), params };
}
