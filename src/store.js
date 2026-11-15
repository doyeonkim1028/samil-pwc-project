'use strict';
// 사건 목록 저장소. 지금은 서버 파일(data/runtime/events.json)에 저장해요.
// 앱 상태는 "원본 데이터 + 사건 목록"으로 다시 계산하므로, 저장소를 DB로 바꿔도 load/save 두 함수만 바꾸면 돼요.
const fs = require('fs');
const path = require('path');

const FILE = process.env.EVENTS_FILE || path.join(__dirname, '..', 'data', 'runtime', 'events.json');

function load() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')).events || []; } catch { return []; }
}
function save(events) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.tmp`;
  const body = JSON.stringify({ savedAt: new Date().toISOString(), events }, null, 1);
  fs.writeFileSync(tmp, body);
  // OneDrive·백신이 파일을 잠깐 잡고 있으면 이름 바꾸기가 EPERM/EBUSY로 실패해요 → 잠깐 기다렸다 다시 시도
  for (let i = 0; i < 20; i++) {
    try { fs.renameSync(tmp, FILE); return; } catch (e) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  fs.writeFileSync(FILE, body); // 끝까지 잠겨 있으면 바로 덮어써요
  try { fs.unlinkSync(tmp); } catch { /* 없음 */ }
}

// 시연용 되돌리기 전에 자동 백업 (최근 10개만 남겨요)
const BACKUP_DIR = path.join(path.dirname(FILE), 'backups');
function backup(events) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const name = `events-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  fs.writeFileSync(path.join(BACKUP_DIR, name), JSON.stringify({ savedAt: new Date().toISOString(), events }, null, 1));
  const files = fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.json')).sort();
  files.slice(0, Math.max(0, files.length - 10)).forEach((f) => fs.unlinkSync(path.join(BACKUP_DIR, f)));
  return name;
}
function latestBackup() {
  if (!fs.existsSync(BACKUP_DIR)) return null;
  const files = fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.json')).sort();
  if (!files.length) return null;
  const f = files[files.length - 1];
  return { name: f, events: JSON.parse(fs.readFileSync(path.join(BACKUP_DIR, f), 'utf8')).events || [] };
}
function dropBackup(name) { try { fs.unlinkSync(path.join(BACKUP_DIR, name)); } catch { /* 없음 */ } }

module.exports = { load, save, backup, latestBackup, dropBackup, FILE };
