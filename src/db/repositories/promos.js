/**
 * Репозиторий для «🎁 Акции и скидки (уведомления)» — отдельный промо-канал рассылок.
 * Отправляет только администратор. Подписаны все по умолчанию, храним только отписавшихся.
 */
import { db } from '../index.js';

const PROMO_TTL_DAYS = 30;

const toJson = (value) => (value && value.length ? JSON.stringify(value) : null);

function parseJson(value, fallback) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function mapPromo(row) {
  if (!row) return null;
  return {
    ...row,
    entities: parseJson(row.entities, []),
  };
}

export function getPromo(id) {
  return mapPromo(db.prepare('SELECT * FROM promos WHERE id = ?').get(id));
}

export function createPromo({ userId, authorName = 'Администратор', text, entities = [], photo = null, link = null }) {
  const info = db.prepare(`
    INSERT INTO promos (user_id, author_name, text, entities, photo, link, status, published_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, 'active', datetime('now'), datetime('now', '+${PROMO_TTL_DAYS} days'))
  `).run(userId, authorName, text, toJson(entities), photo, link);
  return getPromo(info.lastInsertRowid);
}

export function closePromo(id) {
  db.prepare("UPDATE promos SET status = 'closed' WHERE id = ?").run(id);
  return getPromo(id);
}

export function getActivePromos(limit = 20) {
  return db.prepare(`
    SELECT * FROM promos
    WHERE status = 'active'
      AND (expires_at IS NULL OR expires_at > datetime('now'))
    ORDER BY published_at DESC, id DESC
    LIMIT ?
  `).all(limit).map(mapPromo);
}

export function isPromosMuted(userId) {
  const row = db.prepare('SELECT 1 FROM promo_mutes WHERE user_id = ?').get(userId);
  return Boolean(row);
}

export function setPromosMuted(userId, muted) {
  if (muted) {
    db.prepare('INSERT OR IGNORE INTO promo_mutes (user_id) VALUES (?)').run(userId);
  } else {
    db.prepare('DELETE FROM promo_mutes WHERE user_id = ?').run(userId);
  }
}

// Отметить, что акция доставлена пользователю (source: broadcast | start)
export function markPromoDelivered(userId, promoId, source = 'broadcast') {
  db.prepare(`
    INSERT OR IGNORE INTO promo_deliveries (user_id, promo_id, source)
    VALUES (?, ?, ?)
  `).run(userId, promoId, source);
}

// Акции, которые пользователь ещё не получал и которые вышли ПОСЛЕ его регистрации:
// такие он не видел в рассылке (рассылка ушла только тем, кто был в боте на тот момент).
export function getUndeliveredPromosForUser(userId, limit = 3) {
  return db.prepare(`
    SELECT p.* FROM promos p
    JOIN users u ON u.telegram_id = ?
    WHERE p.status = 'active'
      AND (p.expires_at IS NULL OR p.expires_at > datetime('now'))
      AND p.published_at < u.created_at
      AND NOT EXISTS (
        SELECT 1 FROM promo_deliveries d
        WHERE d.user_id = u.telegram_id AND d.promo_id = p.id
      )
    ORDER BY p.published_at DESC, p.id DESC
    LIMIT ?
  `).all(userId, limit).map(mapPromo);
}

// Зафиксировать клик по кнопке «Показать ссылку»
export function markPromoClick(userId, promoId) {
  db.prepare('INSERT INTO promo_clicks (user_id, promo_id) VALUES (?, ?)').run(userId, promoId);
}

// Статистика кликов по одной акции
export function getPromoClickStats(promoId) {
  return db.prepare(`
    SELECT COUNT(*) AS total, COUNT(DISTINCT user_id) AS people
    FROM promo_clicks WHERE promo_id = ?
  `).get(promoId) || { total: 0, people: 0 };
}

// Сводка по активным акциям: доставлено, клики, сколько человек
export function getPromoAnalytics(limit = 10) {
  return db.prepare(`
    SELECT p.id, p.text, p.published_at,
      (SELECT COUNT(*) FROM promo_deliveries d WHERE d.promo_id = p.id) AS delivered,
      (SELECT COUNT(*) FROM promo_clicks c WHERE c.promo_id = p.id) AS clicks,
      (SELECT COUNT(DISTINCT c.user_id) FROM promo_clicks c WHERE c.promo_id = p.id) AS people
    FROM promos p
    WHERE p.status = 'active'
    ORDER BY p.published_at DESC, p.id DESC
    LIMIT ?
  `).all(limit);
}

export function getPromoRecipientIds() {
  return db.prepare(`
    SELECT telegram_id FROM users
    WHERE telegram_id > 0
      AND telegram_id NOT IN (SELECT user_id FROM promo_mutes)
  `).all().map(r => r.telegram_id);
}

export function getPromoSubscribersCount() {
  const row = db.prepare(`
    SELECT COUNT(*) AS count FROM users
    WHERE telegram_id > 0
      AND telegram_id NOT IN (SELECT user_id FROM promo_mutes)
  `).get();
  return row?.count || 0;
}
