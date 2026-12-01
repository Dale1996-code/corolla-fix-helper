import fs from "node:fs";
import path from "node:path";
import { db } from "./database.js";
import { config } from "./config.js";
import { ensureAppSettingsRecord } from "./services/appSettingsService.js";
import { md5Hex } from "./utils/fileMd5.js";
import { ARCHIVE_LOG_EVENTS_MIGRATION } from "./services/documentArchiveService.js";

// Filename of the optional demo document, stored under config.uploadsDir.
const SEED_DOCUMENT_STORED_FILENAME = "sample-maintenance-schedule.pdf";

function ensureColumn(tableName, columnName, columnDefinition) {
  const columns = db.prepare(`PRAGMA table_info(${tableName})`).all();
  const hasColumn = columns.some((column) => column.name === columnName);

  if (!hasColumn) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDefinition}`);
  }
}

function createTables() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS vehicles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      year INTEGER NOT NULL,
      make TEXT NOT NULL,
      model TEXT NOT NULL,
      trim TEXT,
      engine TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      document_system_defaults TEXT NOT NULL DEFAULT '[]',
      document_type_defaults TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      original_filename TEXT NOT NULL,
      stored_filename TEXT,
      file_path TEXT,
      file_type TEXT,
      system TEXT NOT NULL,
      subsystem TEXT,
      document_type TEXT NOT NULL,
      source TEXT,
      notes TEXT,
      file_md5 TEXT,
      extracted_text TEXT,
      extraction_status TEXT NOT NULL DEFAULT 'not_attempted',
      page_count INTEGER,
      is_favorite INTEGER NOT NULL DEFAULT 0,
      is_bookmarked INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS tags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS document_tags (
      document_id INTEGER NOT NULL,
      tag_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (document_id, tag_id),
      FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE,
      FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS symptoms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      system TEXT,
      suspected_causes TEXT,
      confidence TEXT NOT NULL DEFAULT 'medium',
      severity TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      notes TEXT,
      first_observed_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS symptom_documents (
      symptom_id INTEGER NOT NULL,
      document_id INTEGER NOT NULL,
      PRIMARY KEY (symptom_id, document_id),
      FOREIGN KEY (symptom_id) REFERENCES symptoms(id) ON DELETE CASCADE,
      FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS procedures (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      system TEXT,
      difficulty TEXT NOT NULL DEFAULT 'intermediate',
      tools_needed TEXT,
      parts_needed TEXT,
      safety_notes TEXT,
      steps TEXT,
      confidence TEXT NOT NULL DEFAULT 'medium',
      status TEXT NOT NULL DEFAULT 'draft',
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS procedure_documents (
      procedure_id INTEGER NOT NULL,
      document_id INTEGER NOT NULL,
      PRIMARY KEY (procedure_id, document_id),
      FOREIGN KEY (procedure_id) REFERENCES procedures(id) ON DELETE CASCADE,
      FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS symptom_procedures (
      symptom_id INTEGER NOT NULL,
      procedure_id INTEGER NOT NULL,
      PRIMARY KEY (symptom_id, procedure_id),
      FOREIGN KEY (symptom_id) REFERENCES symptoms(id) ON DELETE CASCADE,
      FOREIGN KEY (procedure_id) REFERENCES procedures(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id INTEGER NOT NULL,
      document_id INTEGER,
      title TEXT,
      body TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      note_type TEXT NOT NULL DEFAULT 'general',
      related_entity_type TEXT NOT NULL DEFAULT 'none',
      related_entity_id INTEGER,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE CASCADE,
      FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS document_chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER NOT NULL,
      page_number INTEGER NOT NULL,
      chunk_index INTEGER NOT NULL,
      chunk_text TEXT NOT NULL,
      embedding BLOB,
      embedding_version TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE,
      UNIQUE (document_id, page_number, chunk_index)
    );

    CREATE INDEX IF NOT EXISTS idx_document_chunks_document_id
      ON document_chunks (document_id);

    CREATE INDEX IF NOT EXISTS idx_document_chunks_page
      ON document_chunks (page_number);

    CREATE TABLE IF NOT EXISTS attachments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_type TEXT NOT NULL,
      entity_id INTEGER NOT NULL,
      original_filename TEXT NOT NULL,
      stored_filename TEXT NOT NULL,
      file_path TEXT,
      mime_type TEXT NOT NULL,
      file_size INTEGER,
      caption TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_attachments_entity
      ON attachments (entity_type, entity_id);
  `);

  ensureColumn("documents", "file_type", "TEXT");
  ensureColumn("documents", "subsystem", "TEXT");
  ensureColumn("documents", "source", "TEXT");
  ensureColumn("documents", "file_md5", "TEXT");
  ensureColumn(
    "documents",
    "extraction_status",
    "TEXT NOT NULL DEFAULT 'not_attempted'"
  );
  ensureColumn("documents", "page_count", "INTEGER");
  ensureColumn("documents", "is_bookmarked", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn("symptoms", "system", "TEXT");
  ensureColumn("symptoms", "suspected_causes", "TEXT");
  ensureColumn("symptoms", "confidence", "TEXT NOT NULL DEFAULT 'medium'");
  ensureColumn("symptoms", "notes", "TEXT");
  ensureColumn("procedures", "difficulty", "TEXT NOT NULL DEFAULT 'intermediate'");
  ensureColumn("procedures", "tools_needed", "TEXT");
  ensureColumn("procedures", "parts_needed", "TEXT");
  ensureColumn("procedures", "safety_notes", "TEXT");
  ensureColumn("procedures", "steps", "TEXT");
  ensureColumn("procedures", "confidence", "TEXT NOT NULL DEFAULT 'medium'");
  ensureColumn("notes", "content", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("notes", "note_type", "TEXT NOT NULL DEFAULT 'general'");
  ensureColumn("notes", "related_entity_type", "TEXT NOT NULL DEFAULT 'none'");
  ensureColumn("notes", "related_entity_id", "INTEGER");
  ensureColumn("document_chunks", "embedding", "BLOB");
  ensureColumn("document_chunks", "embedding_version", "TEXT");

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_document_chunks_embedding_version
      ON document_chunks (embedding_version);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_file_md5
      ON documents (file_md5)
      WHERE file_md5 IS NOT NULL AND TRIM(file_md5) <> '';

    CREATE UNIQUE INDEX IF NOT EXISTS idx_tags_name
      ON tags (name COLLATE NOCASE);

    CREATE INDEX IF NOT EXISTS idx_document_tags_document_id
      ON document_tags (document_id);

    CREATE INDEX IF NOT EXISTS idx_document_tags_tag_id
      ON document_tags (tag_id);
  `);
}

// Migration 002: additive Repair Checklists feature. Two vehicle-scoped tables
// that stand on their own — no changes to existing tables. Items cascade-delete
// with their parent checklist (foreign keys are enabled in database.js).
function createRepairChecklistsTables() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS repair_checklists (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'planned',
      description TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS repair_checklist_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      checklist_id INTEGER NOT NULL,
      text TEXT NOT NULL,
      is_done INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (checklist_id) REFERENCES repair_checklists(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_repair_checklist_items_checklist
      ON repair_checklist_items (checklist_id);
  `);
}

// Reverse-link and sort indexes. Each column order matches how the query it
// serves filters (equality columns first) then sorts (sort columns in order):
//   - documents list sorts by (created_at DESC, id DESC) with no equality
//     filter, so (created_at, id) lets SQLite scan the index backward instead of
//     building a temp B-tree for ORDER BY.
//   - The link tables' primary keys start with the OWNING id (symptom_id /
//     procedure_id / symptom_id), so a lookup by the OTHER id (document_id /
//     procedure_id) has no usable prefix and scans; these indexes cover that
//     reverse direction and the matching ON DELETE CASCADE.
//   - repair_checklists filters by vehicle_id then sorts by (updated_at, id);
//     repair_checklist_items filters by checklist_id then sorts by
//     (sort_order, id) — the composite indexes cover both filter and sort.
// All are CREATE INDEX IF NOT EXISTS, so this migration only adds indexes and
// never touches row data.
function createLinkAndSortIndexes() {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_documents_created_at
      ON documents (created_at, id);

    CREATE INDEX IF NOT EXISTS idx_symptom_documents_document_id
      ON symptom_documents (document_id);

    CREATE INDEX IF NOT EXISTS idx_procedure_documents_document_id
      ON procedure_documents (document_id);

    CREATE INDEX IF NOT EXISTS idx_symptom_procedures_procedure_id
      ON symptom_procedures (procedure_id);

    CREATE INDEX IF NOT EXISTS idx_repair_checklists_vehicle_updated
      ON repair_checklists (vehicle_id, updated_at, id);

    CREATE INDEX IF NOT EXISTS idx_repair_checklist_items_order
      ON repair_checklist_items (checklist_id, sort_order, id);
  `);
}

// Migration 004: repair history (roadmap N3). Two additive, vehicle-scoped
// tables recording a repair that was actually carried out. Nothing existing is
// touched — no ALTER on `vehicles`, no change to `repair_checklists`.
//
// The odometer lives HERE, on the repair, and there is deliberately no
// `vehicles.current_odometer`. A reading taken on the day of a job is a
// historical fact; a "current" odometer is a derived maximum, and storing both
// would create two writable sources of truth for one number with no rule for
// reconciling them. Nothing in the app reads a current odometer today, and
// `SELECT MAX(odometer_miles) FROM repair_history` answers the question if
// anything ever does.
//
// The integrity strategy is LIVE FOREIGN KEY + HISTORICAL SNAPSHOT, and both
// halves are load-bearing:
//
//   - Every inbound foreign key is ON DELETE SET NULL, never CASCADE. Deleting a
//     symptom, a checklist, or a document must not delete the owner's record
//     that they did the work. This matches what documentService.deleteDocument
//     already does by hand for note links.
//   - The *_title columns are snapshots taken when the row is written. They are
//     what keeps a history row readable after its links are gone or its linked
//     records have been renamed: a completed repair must never silently change
//     because a current record changed.
//
// The one CASCADE is repair_history -> repair_history_documents, where the child
// genuinely belongs to the parent.
//
// What is deliberately NOT stored: planner `sourceId` values (S1, S2, ...) and
// chunk ids. Source ids are request-local (Ask) or run-wide (planner)
// identifiers with no meaning outside the run that minted them, and
// documentChunkService rebuilds chunk rows on re-extraction, so a chunk id is
// stale the next time a PDF is re-extracted. `document_id` + `page_number`
// survives both, and is exactly what the client's buildDocumentFileLink already
// needs to deep-link a cited page.
function createRepairHistoryTables() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS repair_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id INTEGER NOT NULL,
      performed_on TEXT NOT NULL,
      odometer_miles INTEGER
        CHECK (
          odometer_miles IS NULL
          OR (odometer_miles >= 0 AND odometer_miles <= 2000000)
        ),
      title TEXT NOT NULL,
      outcome TEXT NOT NULL DEFAULT 'unknown'
        CHECK (outcome IN ('fixed', 'partial', 'not_fixed', 'unknown')),
      summary TEXT NOT NULL DEFAULT '',
      follow_up TEXT NOT NULL DEFAULT '',
      symptom_id INTEGER,
      symptom_title TEXT NOT NULL DEFAULT '',
      checklist_id INTEGER,
      checklist_title TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE CASCADE,
      FOREIGN KEY (symptom_id) REFERENCES symptoms(id) ON DELETE SET NULL,
      FOREIGN KEY (checklist_id) REFERENCES repair_checklists(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS repair_history_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      repair_history_id INTEGER NOT NULL,
      document_id INTEGER,
      document_title TEXT NOT NULL,
      page_number INTEGER CHECK (page_number IS NULL OR page_number > 0),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (repair_history_id) REFERENCES repair_history(id) ON DELETE CASCADE,
      FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_repair_history_vehicle_performed
      ON repair_history (vehicle_id, performed_on, id);

    CREATE INDEX IF NOT EXISTS idx_repair_history_symptom
      ON repair_history (symptom_id);

    CREATE INDEX IF NOT EXISTS idx_repair_history_checklist
      ON repair_history (checklist_id);

    -- Not redundant with the partial unique index below: that one is filtered on
    -- document_id IS NOT NULL, so SQLite cannot use it for the ordinary read
    -- that must also return provenance rows whose document was deleted.
    CREATE INDEX IF NOT EXISTS idx_repair_history_documents_history
      ON repair_history_documents (repair_history_id, id);

    -- Covers the ON DELETE SET NULL sweep when a document is deleted, the same
    -- way migration 003's reverse-link indexes cover their cascades.
    CREATE INDEX IF NOT EXISTS idx_repair_history_documents_document
      ON repair_history_documents (document_id);

    -- Partial ON PURPOSE. Once a document is deleted its provenance rows keep
    -- their snapshot and drop to document_id NULL; several such rows can belong
    -- to one history record, and an unfiltered unique index would have to treat
    -- them as colliding. Note this is a BACKSTOP, not the deduplication
    -- guarantee: SQLite treats NULLs as distinct, so two citations of the same
    -- document with no page number would both pass here. Deduplication of
    -- caller input is done deterministically in repairHistoryService.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_repair_history_documents_unique
      ON repair_history_documents (repair_history_id, document_id, page_number)
      WHERE document_id IS NOT NULL;
  `);
}

// Migration 005: durable checklist provenance (roadmap N3.2). One additive
// table, plus one partial unique index on the EXISTING `repair_history` table.
// Nothing in migrations 001-004 is edited.
//
// THE GAP THIS CLOSES. A Repair Planner run produces structured citations that
// each carry a `documentId` and a `pageNumber`. `buildPlannerChecklistDraft`
// rendered those into prose ("Brake Service Guide, page 4") and then dropped the
// structure on the floor: the saved checklist held a sentence a human could
// read, and nothing a query could follow. N3.1 built the destination
// (`repair_history_documents`); this table is the missing middle, so evidence
// survives the walk from a plan to a completed repair.
//
// `repair_checklist_documents` deliberately mirrors `repair_history_documents`
// column for column, because it is the same kind of fact at an earlier moment
// and completion copies one into the other verbatim. Same LIVE FOREIGN KEY +
// HISTORICAL SNAPSHOT strategy, and both halves are load-bearing for the reasons
// documented on migration 004:
//
//   - `document_id` is ON DELETE SET NULL. Deleting a PDF must not delete the
//     record of which page backed the work.
//   - `document_title` is a snapshot taken at write time, which is what keeps
//     the row readable after the document is renamed or removed.
//
// The CASCADE on `repair_checklist_id` is the ordinary parent/child one: these
// rows belong to the checklist and mean nothing without it. That is safe
// precisely BECAUSE completion copies them into `repair_history_documents`
// rather than pointing at them -- deleting a completed checklist later drops
// these rows and leaves the history copy untouched.
//
// What is deliberately NOT stored here, exactly as on migration 004: planner
// `sourceId` values (S1, S2, ...), chunk ids, embedding ids, and the plan run
// id. Source ids are scoped to the run that minted them, chunk rows are rebuilt
// on re-extraction, and the run itself is an in-memory record that expires in
// hours. `document_id` + title snapshot + `page_number` is the only identity
// that outlives all three.
function createRepairChecklistProvenance() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS repair_checklist_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      repair_checklist_id INTEGER NOT NULL,
      document_id INTEGER,
      document_title TEXT NOT NULL,
      page_number INTEGER CHECK (page_number IS NULL OR page_number > 0),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (repair_checklist_id) REFERENCES repair_checklists(id) ON DELETE CASCADE,
      FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE SET NULL
    );

    -- The ordinary read: every provenance row for one checklist, including the
    -- rows whose document has since been deleted. The partial unique index below
    -- is filtered, so SQLite cannot serve this read from it.
    CREATE INDEX IF NOT EXISTS idx_repair_checklist_documents_checklist
      ON repair_checklist_documents (repair_checklist_id, id);

    -- Covers the ON DELETE SET NULL sweep when a document is deleted.
    CREATE INDEX IF NOT EXISTS idx_repair_checklist_documents_document
      ON repair_checklist_documents (document_id);

    -- Partial for the same reason as its repair_history_documents twin: once a
    -- document is deleted its rows drop to document_id NULL, and several such
    -- rows can belong to one checklist. A BACKSTOP, not the deduplication
    -- guarantee -- SQLite treats NULLs as distinct, so deduplication of planner
    -- citations is done deterministically in repairChecklistProvenanceService.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_repair_checklist_documents_unique
      ON repair_checklist_documents (repair_checklist_id, document_id, page_number)
      WHERE document_id IS NOT NULL;
  `);

  // ONE CHECKLIST IS ONE REPAIR. Completing a checklist writes a repair_history
  // row that links back to it, and a second completion of the same checklist
  // would record the same physical job twice with no way to tell the copies
  // apart afterwards.
  //
  // This is enforced in the SCHEMA rather than by a read-then-write check in the
  // service, because a check is only ever as good as the window between it and
  // the insert. The service does check first -- so a repeat completion gets a
  // clean, explanatory response instead of a constraint error -- but the index is
  // what makes the guarantee true. Partial on IS NOT NULL because `checklist_id`
  // is ON DELETE SET NULL: once a completed checklist is deleted its history row
  // drops to NULL, and any number of such orphaned records may coexist.
  //
  // It binds BOTH entry points, not just completion: the N3.1 CRUD route can
  // also link a history record to a checklist, and one repair recorded twice is
  // the same mistake whichever door it came through.
  const duplicateChecklistLink = db
    .prepare(`
      SELECT checklist_id, COUNT(*) AS total
      FROM repair_history
      WHERE checklist_id IS NOT NULL
      GROUP BY checklist_id
      HAVING total > 1
      LIMIT 1
    `)
    .get();

  // Checked up front so a pre-existing duplicate fails with a sentence naming
  // the offending checklist, rather than a bare "UNIQUE constraint failed"
  // during startup.
  if (duplicateChecklistLink) {
    throw new Error(
      `Cannot apply migration 005: repair checklist ${duplicateChecklistLink.checklist_id} is linked ` +
        `to ${duplicateChecklistLink.total} repair history records, but one checklist records one ` +
        "repair. Delete or re-link the duplicate repair_history rows, then restart."
    );
  }

  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_repair_history_checklist_unique
      ON repair_history (checklist_id)
      WHERE checklist_id IS NOT NULL;
  `);
}

// The owner's vehicle variant details (N5, docs/n5-applicability-design.md
// §6.1): engine code, build plant, transmission code, VSC, and Smart Key. The
// manuals print some specifications per variant, often in one table, and these
// are what let the app tell which row is this car's.
//
// Every column is NULLABLE and NOTHING IS SEEDED. Unknown is a real state that
// the applicability check reads as "cannot be confirmed", never as a match, so
// guessing a value here (a 1.8L Corolla is usually a 2ZR-FE) would be the exact
// silent assumption N5 exists to remove. Only the owner sets these, in Settings.
// The CHECKs mirror vehicleApplicabilityProfile.js so a direct SQL write cannot
// store a plant or flag the app would refuse.
function addVehicleApplicabilityProfile() {
  ensureColumn("vehicles", "engine_code", "TEXT");
  ensureColumn(
    "vehicles",
    "build_plant",
    "TEXT CHECK (build_plant IS NULL OR build_plant IN ('TMC','NUMMI','TMMC'))"
  );
  ensureColumn("vehicles", "transmission_code", "TEXT");
  ensureColumn("vehicles", "has_vsc", "INTEGER CHECK (has_vsc IS NULL OR has_vsc IN (0,1))");
  ensureColumn(
    "vehicles",
    "has_smart_key",
    "INTEGER CHECK (has_smart_key IS NULL OR has_smart_key IN (0,1))"
  );
}

// Migration 007: give web uploads the `file_md5` that bulk import has always
// recorded (audit 1B-03, owner decision D6). Data only: no table, column, or
// index changes.
//
// THE GAP THIS CLOSES. `file_md5` and its unique index are what stop the same
// PDF from entering the library twice, but only `npm run import` ever wrote the
// column. Every web upload was stored with NULL, so uploading a manual twice
// gave two documents, and the importer could not recognise a manual that had
// been uploaded first. Uploads write the hash from now on; this fills it in for
// the rows uploaded before that.
//
// For each row with no hash, oldest first, the stored file is read and hashed.
// The hash is written only if NO other row already holds it, so the oldest copy
// of a file keeps the hash and every LATER copy keeps NULL -- the unique index
// forbids two rows sharing it, and choosing which duplicate to delete is the
// owner's call, not a migration's. A row whose file is missing or unreadable
// also keeps NULL. Neither case stops startup: each is reported on the console
// by numeric document id only (the log-safe convention: no titles or
// filenames), and the migration is recorded as applied. Nothing here deletes a
// row or a file, and nothing but `file_md5` is written.
function backfillUploadedDocumentMd5() {
  const rows = db
    .prepare(`
      SELECT id, stored_filename, file_path
      FROM documents
      WHERE file_md5 IS NULL OR TRIM(file_md5) = ''
      ORDER BY id ASC
    `)
    .all();

  if (!rows.length) {
    return;
  }

  const findHashOwner = db.prepare("SELECT id FROM documents WHERE file_md5 = ? LIMIT 1");
  const writeHash = db.prepare("UPDATE documents SET file_md5 = ? WHERE id = ?");
  const leftNull = [];
  let backfilled = 0;

  for (const row of rows) {
    // Same resolution as documentService.resolveStoredFilePath: basename only,
    // so a stored value can never reach outside the uploads folder.
    const fileName = path.basename(String(row.stored_filename || row.file_path || ""));

    if (!fileName) {
      leftNull.push(`document ${row.id} (no stored file name)`);
      continue;
    }

    let fileMd5;

    try {
      fileMd5 = md5Hex(fs.readFileSync(path.join(config.uploadsDir, fileName)));
    } catch (error) {
      const reason =
        error?.code === "ENOENT"
          ? "stored file missing"
          : `stored file unreadable: ${error?.code || "error"}`;
      leftNull.push(`document ${row.id} (${reason})`);
      continue;
    }

    const owner = findHashOwner.get(fileMd5);

    if (owner) {
      leftNull.push(`document ${row.id} (same file as document ${owner.id})`);
      continue;
    }

    writeHash.run(fileMd5, row.id);
    backfilled += 1;
  }

  console.log(
    `[migration 007] Recorded file_md5 for ${backfilled} of ${rows.length} uploaded document(s).`
  );

  if (leftNull.length) {
    console.warn(
      `[migration 007] ${leftNull.length} document(s) keep file_md5 NULL: ${leftNull.join("; ")}.`
    );
  }
}

// Migration 008: give every chunk room for its applicability scope (N5 P2,
// docs/n5-applicability-design.md §6.1 part 3). Two NULLABLE text columns:
//
//   scope_at_start -- the engine/plant scope in effect at the chunk's first
//                     word, as JSON. A chunk that names no engine itself still
//                     records that it opens inside, say, a "(for 2AZ-FE)" block.
//   scope_version  -- which tagger rules produced it (APPLICABILITY_SCOPE_VERSION),
//                     much as `embedding_version` names the embedding model.
//
// The columns only. Nothing is computed here: existing chunks read NULL, which
// means "not computed yet" and never "applies", until `npm run
// backfill:applicability` fills them; new chunks get theirs from the rebuild.
// Text, embeddings, and embedding versions are not touched, so nothing needs
// re-embedding. Nothing READS these columns until a later phase enforces scope
// (applicabilityNotEnforced.test.js fails if something starts to).
function addDocumentChunkApplicabilityScope() {
  ensureColumn("document_chunks", "scope_at_start", "TEXT");
  ensureColumn("document_chunks", "scope_version", "TEXT");
}

// Soft archive (library cleanup). A document with `archived_at` set leaves every
// evidence-selection path but keeps its row, chunks, embeddings, links, and PDF,
// so restore is exact. All three columns are nullable with no default: every
// existing document reads as active after the upgrade, and nothing else is
// touched. The log records every archive and restore. It deliberately has no
// foreign key, so the audit trail outlives a later permanent delete. Its
// largest id doubles as the library generation the embedding cache is keyed on
// (services/documentArchiveService.js).
function addDocumentArchive() {
  ensureColumn("documents", "archived_at", "TEXT");
  ensureColumn("documents", "archived_reason", "TEXT");
  ensureColumn("documents", "archive_batch", "TEXT");
  db.exec(`
    CREATE TABLE IF NOT EXISTS document_archive_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('archive', 'restore')),
      batch TEXT,
      reason TEXT,
      source TEXT NOT NULL,
      chunk_count INTEGER NOT NULL,
      chunk_digest TEXT NOT NULL,
      file_md5 TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_document_archive_log_document
      ON document_archive_log (document_id, id);
  `);
}

// Migration 010: the archive log gains per-run operation ids and records
// permanent deletes (Codex follow-up review of PR #211).
//
//   operation_id -- one per archive / restore / delete run, so an Undo can
//                   reverse exactly one run even when runs share a batch label.
//                   Rows written before 010 keep NULL: no id is invented for
//                   history that never had one.
//   'delete'     -- deleteDocument appends a delete event in the same
//                   transaction as the delete, so the library generation (the
//                   log's largest id) moves on archive, restore, AND delete, and
//                   an AI request can tell that a source it was shown is gone.
//
// Widening the action CHECK means rebuilding the table. Every row is copied
// with its id; log rows are never deleted, so the AUTOINCREMENT sequence
// continues from the largest id and no id is reused. An operation_id the table
// already has (databases from the unmerged revision that briefly added it to
// 009) is kept.
function rebuildDocumentArchiveLog() {
  const columns = db.prepare("PRAGMA table_info(document_archive_log)").all().map((column) => column.name);
  const operationSource = columns.includes("operation_id") ? "operation_id" : "NULL";

  db.exec(`
    CREATE TABLE document_archive_log_010 (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('archive', 'restore', 'delete')),
      batch TEXT,
      reason TEXT,
      source TEXT NOT NULL,
      chunk_count INTEGER NOT NULL,
      chunk_digest TEXT NOT NULL,
      file_md5 TEXT,
      operation_id TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    INSERT INTO document_archive_log_010
      (id, document_id, action, batch, reason, source, chunk_count, chunk_digest, file_md5, operation_id, created_at)
    SELECT id, document_id, action, batch, reason, source, chunk_count, chunk_digest, file_md5, ${operationSource}, created_at
    FROM document_archive_log
    ORDER BY id;

    DROP TABLE document_archive_log;
    ALTER TABLE document_archive_log_010 RENAME TO document_archive_log;

    CREATE INDEX idx_document_archive_log_document
      ON document_archive_log (document_id, id);

    CREATE INDEX idx_document_archive_log_operation
      ON document_archive_log (operation_id);
  `);
}

function seedVehicle() {
  // One-vehicle workspace: only insert when no vehicle exists at all. Matching
  // on the original year/make/model/trim would insert a second hidden row once
  // the user edits their vehicle details in Settings.
  const existingVehicle = db
    .prepare("SELECT id FROM vehicles ORDER BY id ASC LIMIT 1")
    .get();

  if (existingVehicle) {
    return existingVehicle.id;
  }

  const insertVehicle = db.prepare(`
    INSERT INTO vehicles (year, make, model, trim, engine)
    VALUES (?, ?, ?, ?, ?)
  `);

  const result = insertVehicle.run(2009, "Toyota", "Corolla", "LE", "1.8L");
  return result.lastInsertRowid;
}

function seedDocument(vehicleId) {
  const existingDocument = db
    .prepare("SELECT id FROM documents WHERE original_filename = ?")
    .get("2009-corolla-maintenance-sample.pdf");

  if (existingDocument) {
    return existingDocument.id;
  }

  const insertDocument = db.prepare(`
    INSERT INTO documents (
      vehicle_id,
      title,
      original_filename,
      stored_filename,
      file_path,
      file_type,
      system,
      subsystem,
      document_type,
      source,
      notes,
      extracted_text,
      extraction_status,
      page_count,
      is_favorite,
      is_bookmarked
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const result = insertDocument.run(
    vehicleId,
    "Sample Maintenance Schedule",
    "2009-corolla-maintenance-sample.pdf",
    "sample-maintenance-schedule.pdf",
    "server/uploads/sample-maintenance-schedule.pdf",
    "application/pdf",
    "Engine",
    "Routine Service",
    "Maintenance Schedule",
    "Seed Data",
      "Sample document used to verify document import and browsing.",
    "Oil changes every 5,000 miles. Inspect belts, hoses, spark plugs, and engine air filter.",
    "completed",
    1,
    1,
    1
  );

  return result.lastInsertRowid;
}

function seedDocumentTags(documentId) {
  const existingLink = db
    .prepare("SELECT 1 FROM document_tags WHERE document_id = ? LIMIT 1")
    .get(documentId);

  if (existingLink) {
    return;
  }

  const insertTag = db.prepare("INSERT OR IGNORE INTO tags (name) VALUES (?)");
  const findTag = db.prepare("SELECT id FROM tags WHERE name = ? COLLATE NOCASE");
  const linkTag = db.prepare(
    "INSERT OR IGNORE INTO document_tags (document_id, tag_id) VALUES (?, ?)"
  );

  for (const tagName of ["maintenance", "engine", "sample"]) {
    insertTag.run(tagName);
    const tag = findTag.get(tagName);

    if (tag) {
      linkTag.run(documentId, tag.id);
    }
  }
}

function backfillSeedDocument() {
  db.prepare(`
    UPDATE documents
    SET
      file_type = COALESCE(file_type, 'application/pdf'),
      subsystem = COALESCE(subsystem, 'Routine Service'),
      source = COALESCE(source, 'Seed Data'),
      extraction_status = CASE
        WHEN extraction_status IS NULL OR extraction_status = '' THEN 'completed'
        ELSE extraction_status
      END,
      page_count = COALESCE(page_count, 1),
      updated_at = CURRENT_TIMESTAMP
    WHERE original_filename = ?
  `).run("2009-corolla-maintenance-sample.pdf");
}

function seedDocumentChunks(documentId) {
  if (!documentId) {
    return;
  }

  const existingChunk = db
    .prepare("SELECT id FROM document_chunks WHERE document_id = ? LIMIT 1")
    .get(documentId);

  if (existingChunk) {
    return;
  }

  const seedRow = db
    .prepare("SELECT extracted_text FROM documents WHERE id = ?")
    .get(documentId);
  const seedText =
    typeof seedRow?.extracted_text === "string" ? seedRow.extracted_text.trim() : "";

  if (!seedText) {
    return;
  }

  db.prepare(`
    INSERT INTO document_chunks (document_id, page_number, chunk_index, chunk_text)
    VALUES (?, 1, 0, ?)
  `).run(documentId, seedText);
}

function backfillNotesData() {
  db.exec(`
    UPDATE notes
    SET content = COALESCE(NULLIF(content, ''), body, '')
    WHERE content IS NULL OR TRIM(content) = '';

    UPDATE notes
    SET related_entity_type = 'document',
        related_entity_id = document_id
    WHERE (related_entity_type IS NULL OR TRIM(related_entity_type) = '')
      AND document_id IS NOT NULL
      AND (related_entity_id IS NULL OR related_entity_id <= 0);

    UPDATE notes
    SET note_type = 'general'
    WHERE note_type IS NULL OR TRIM(note_type) = '';
  `);
}

// Write a minimal but structurally valid PDF for the demo document so it points
// at a real file on disk instead of a dangling reference.
function ensureSeedDocumentFile() {
  fs.mkdirSync(config.uploadsDir, { recursive: true });

  const target = path.join(config.uploadsDir, SEED_DOCUMENT_STORED_FILENAME);

  if (fs.existsSync(target)) {
    return;
  }

  const minimalPdf = [
    "%PDF-1.4",
    "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj",
    "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj",
    "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj",
    "trailer<</Root 1 0 R>>",
    "%%EOF",
    "",
  ].join("\n");

  fs.writeFileSync(target, minimalPdf, "latin1");
}

// Whether to seed the optional demo/sample workspace data. Off unless SEED_DEMO
// is explicitly truthy, so a real workspace stays empty until the user adds
// their own documents. `npm run demo:seed` sets this for a one-off load.
function shouldSeedDemoData() {
  const value = process.env.SEED_DEMO;

  if (typeof value !== "string" || !value.trim()) {
    return false;
  }

  return !["0", "false", "no", "off"].includes(value.trim().toLowerCase());
}

/**
 * Seed the demo/sample document, its tags, and its retrievable chunks.
 *
 * Kept out of the default startup path and exposed for the explicit
 * `npm run demo:seed` script (see src/scripts/demoSeed.js).
 */
export function seedDemoData() {
  const existingVehicle = db
    .prepare("SELECT id FROM vehicles ORDER BY id ASC LIMIT 1")
    .get();
  const vehicleId = existingVehicle ? existingVehicle.id : seedVehicle();

  ensureSeedDocumentFile();
  const seedDocumentId = seedDocument(vehicleId);
  seedDocumentTags(seedDocumentId);
  backfillSeedDocument();
  seedDocumentChunks(seedDocumentId);
}

// --- Schema migrations -----------------------------------------------------
//
// A small version table records which numbered migrations have run, so future
// schema changes can be added as new numbered steps instead of ad hoc edits.
// Existing installs are safe: the initial schema is idempotent (CREATE TABLE IF
// NOT EXISTS + ensureColumn), so recording it as "001" the first time after this
// change never drops or rewrites data.

function ensureSchemaMigrationsTable() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
}

function hasMigrationRun(name) {
  return Boolean(
    db.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(name)
  );
}

/**
 * Run a numbered migration exactly once. The migration body and the bookkeeping
 * insert share one transaction, so a failure rolls back without recording a
 * half-applied migration.
 */
function runMigration(name, migrate, beforeMigration) {
  if (hasMigrationRun(name)) {
    return;
  }

  beforeMigration?.(name);
  db.exec("BEGIN IMMEDIATE TRANSACTION");

  try {
    // Check again now that this connection holds the write lock: another
    // process (the app starting while a CLI --apply initializes, or the other
    // way round) may have applied this migration since the unlocked check
    // above. The unlocked check stays as the cheap common path.
    if (hasMigrationRun(name)) {
      db.exec("COMMIT");
      return;
    }

    migrate();
    db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(name);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/**
 * @param {{ beforeMigration?: (name: string) => void }} [options]
 *   beforeMigration: a test-only synchronization point, called for a pending
 *   migration after the unlocked "already applied?" check and before the write
 *   lock is taken -- the window in which another process can migrate first.
 */
export function initializeDatabase({ beforeMigration } = {}) {
  ensureSchemaMigrationsTable();
  runMigration("001_initial_schema", createTables, beforeMigration);
  runMigration("002_repair_checklists", createRepairChecklistsTables, beforeMigration);
  runMigration("003_link_and_sort_indexes", createLinkAndSortIndexes, beforeMigration);
  runMigration("004_repair_history", createRepairHistoryTables, beforeMigration);
  runMigration("005_repair_checklist_provenance", createRepairChecklistProvenance, beforeMigration);
  runMigration("006_vehicle_applicability_profile", addVehicleApplicabilityProfile, beforeMigration);
  runMigration("007_backfill_upload_file_md5", backfillUploadedDocumentMd5, beforeMigration);
  runMigration("008_document_chunk_applicability_scope", addDocumentChunkApplicabilityScope, beforeMigration);
  runMigration("009_document_archive", addDocumentArchive, beforeMigration);
  runMigration(ARCHIVE_LOG_EVENTS_MIGRATION, rebuildDocumentArchiveLog, beforeMigration);

  ensureAppSettingsRecord();
  seedVehicle();

  if (shouldSeedDemoData()) {
    seedDemoData();
  }

  backfillNotesData();
}
