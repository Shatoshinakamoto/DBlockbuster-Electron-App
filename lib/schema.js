/**
 * Local provider database layout. Safe to run on every start: existing
 * tables and rows are left untouched.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS "Broadcasters" (
  "Id" INTEGER,
  "Type" TEXT,
  "FileId" INTEGER,
  "Domain" TEXT,
  "FileType" TEXT,
  "FileIndex" INTEGER,
  "Quality" TEXT DEFAULT 'HD'
);
CREATE TABLE IF NOT EXISTS "Movies" (
  "Id" INTEGER,
  "FileType" TEXT,
  "FilePath" TEXT,
  "FileIndex" INTEGER,
  "Quality" TEXT DEFAULT 'HD'
);
CREATE TABLE IF NOT EXISTS "Providable" (
  "Id" INTEGER,
  "Type" TEXT,
  "Name" TEXT,
  "Info" TEXT,
  "Date" TEXT,
  "BackgroundImageUrl" TEXT,
  "Season" INTEGER,
  "Episode" INTEGER,
  "AmountOfFiles" INTEGER,
  "Quality" TEXT DEFAULT 'HD'
);
CREATE TABLE IF NOT EXISTS "TVShows" (
  "Id" INTEGER,
  "Season" INTEGER,
  "Episode" INTEGER,
  "FileType" TEXT,
  "FilePath" TEXT,
  "FileIndex" INTEGER,
  "Quality" TEXT DEFAULT 'HD'
);
`;

function createTables(db) {
  db.exec(SCHEMA);
}

module.exports = { SCHEMA, createTables };
