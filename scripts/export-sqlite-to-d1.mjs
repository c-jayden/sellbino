#!/usr/bin/env node
/**
 * 将本地旧版 data/sellbino.sqlite 导出为可直接导入 Cloudflare D1 的 SQL 文件：
 *   node scripts/export-sqlite-to-d1.mjs > data/d1-import.sql
 *   pnpm exec wrangler d1 execute sellbino-db --remote --file=data/d1-import.sql
 *
 * 自动分片：Cloudflare D1 限制单条 SQL 语句不超过 100 KB，
 * 脚本会自动将超过 40 KB 的大字段（如长会话 payload_json）拆成 INSERT + 多条 UPDATE || 拼接，零数据丢失。
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dbPath = path.join(process.cwd(), 'data', 'sellbino.sqlite');
if (!fs.existsSync(dbPath)) {
  console.error('未找到本地数据库文件:', dbPath);
  process.exit(1);
}

const db = new DatabaseSync(dbPath);
const TABLES = [
  { name: 'users', pk: 'id' },
  { name: 'auth_sessions', pk: 'token' },
  { name: 'login_attempts', pk: 'attempt_key' },
  { name: 'sessions', pk: 'id' },
  { name: 'user_models', pk: 'user_id' },
  { name: 'user_amazon_settings', pk: 'user_id' },
  { name: 'user_patrol_configs', pk: 'user_id' },
  { name: 'patrol_runs', pk: 'id' },
  { name: 'user_reports_cache', pk: 'cache_key' },
  { name: 'user_ads_metrics_cache', pk: 'user_id' },
  { name: 'user_ads_pending_reports', pk: 'user_id' },
  { name: 'scheduled_sync_jobs', pk: 'id' },
  { name: 'suspended_runs', pk: 'resume_token' },
];

const CHUNK_SIZE = 35000;

function sqlLiteral(val) {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'NULL';
  return `'${String(val).replace(/'/g, "''")}'`;
}

const existingTables = new Set(
  db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((r) => r.name)
);

for (const { name: table, pk } of TABLES) {
  if (!existingTables.has(table)) continue;
  const rows = db.prepare(`SELECT * FROM "${table}"`).all();
  if (rows.length === 0) continue;
  const cols = Object.keys(rows[0]);
  const colList = cols.map((c) => `"${c}"`).join(', ');

  for (const row of rows) {
    const bigColChunks = [];
    const initialVals = cols.map((c) => {
      const v = row[c];
      if (typeof v === 'string' && v.length > CHUNK_SIZE) {
        const first = v.slice(0, CHUNK_SIZE);
        for (let offset = CHUNK_SIZE; offset < v.length; offset += CHUNK_SIZE) {
          bigColChunks.push({ col: c, chunk: v.slice(offset, offset + CHUNK_SIZE) });
        }
        return sqlLiteral(first);
      }
      return sqlLiteral(v);
    });

    console.log(`INSERT OR REPLACE INTO "${table}" (${colList}) VALUES (${initialVals.join(', ')});`);
    for (const { col, chunk } of bigColChunks) {
      console.log(
        `UPDATE "${table}" SET "${col}" = "${col}" || ${sqlLiteral(chunk)} WHERE "${pk}" = ${sqlLiteral(row[pk])};`
      );
    }
  }
}
