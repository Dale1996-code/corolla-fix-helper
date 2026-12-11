// Run the app's own startup database steps (initializeDatabase: every
// migration, the settings row, the vehicle row) on the database named by
// DATABASE_FILE, then close it cleanly. Exit code 0 means the app can start on
// that database; otherwise the reason is the stderr line that starts with
// "startup-check-failed: " (backupService.js reads that one, because the runtime
// can print its own warnings after it).
//
// Backup verification and restore run this in a child process on a throwaway
// COPY of a backup's database (backupService.js, runDatabaseStartupCheck), so
// "verified" means the app can really open the backup, not just that three
// table names exist. It writes to the file it is given, so it refuses to run
// unless DATABASE_FILE is set explicitly: falling back to the configured
// default would point it at the live library.

if (!process.env.DATABASE_FILE) {
  process.stderr.write("databaseStartupCheck needs DATABASE_FILE set to the copy it may change.\n");
  process.exit(2);
}

try {
  const { initializeDatabase } = await import("../initDatabase.js");
  initializeDatabase();
  const { closeDatabase } = await import("../database.js");
  closeDatabase();
} catch (error) {
  const reason = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim();
  process.stderr.write(`startup-check-failed: ${reason}\n`);
  process.exitCode = 1;
}
