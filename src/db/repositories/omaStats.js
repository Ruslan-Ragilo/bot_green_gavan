/**
 * Аналитика раздела «ОМА — акции и листовки».
 * Считает просмотры раздела, открытия листовки и перелистывания страниц.
 */
import { db } from '../index.js';

export const OMA_EVENT = {
  VIEW_SECTION: 'view_section',
  VIEW_LEAFLET: 'view_leaflet',
  FLIP_LEAFLET: 'flip_leaflet',
};

const insertStmt = db.prepare('INSERT INTO oma_events (user_id, type, page) VALUES (?, ?, ?)');

export function logOmaEvent({ userId, type, page = null }) {
  try {
    insertStmt.run(userId, type, page);
  } catch (err) {
    console.error('[OmaStats] Не удалось записать событие:', err.message);
  }
}

const countsStmt = db.prepare(`
  SELECT type, COUNT(*) AS total, COUNT(DISTINCT user_id) AS people
  FROM oma_events
  WHERE created_at >= ?
  GROUP BY type
`);

function getCountsSince(since) {
  const out = {};
  for (const t of Object.values(OMA_EVENT)) out[t] = { total: 0, people: 0 };
  for (const row of countsStmt.all(since)) {
    out[row.type] = { total: row.total, people: row.people };
  }
  return out;
}

/**
 * Сводка для админ-статистики: за 7 дней и за всё время
 */
export function getOmaStatistics() {
  const weekSince = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
    .toISOString()
    .replace('T', ' ')
    .slice(0, 19);

  return {
    week: getCountsSince(weekSince),
    allTime: getCountsSince('1970-01-01 00:00:00'),
  };
}
