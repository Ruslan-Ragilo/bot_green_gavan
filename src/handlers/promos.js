/**
 * «🎁 Акции и скидки (уведомления)» — отдельный промо-канал рассылок.
 * Отправляет только администратор (/promo или кнопка в админке). Подписаны все по умолчанию,
 * в каждом сообщении — кнопка «Отписаться». Сервисный «Сигнал Гавани» живёт отдельно.
 */
import { Composer, InlineKeyboard } from 'grammy';
import { isAdmin } from '../../config.js';
import {
  createPromo,
  getPromo,
  getActivePromos,
  closePromo,
  isPromosMuted,
  setPromosMuted,
  getPromoRecipientIds,
  getPromoSubscribersCount,
  markPromoDelivered,
  getUndeliveredPromosForUser,
  markPromoClick,
} from '../db/repositories/promos.js';
import { formatWhen } from '../services/makers.js';
import { rich, cleanEntities } from '../utils/richText.js';
import { renderScreen } from '../utils/cleanChat.js';
import { setPendingInput, getPendingInput, clearPendingInput } from '../utils/pendingInput.js';

export const promoComposer = new Composer();

const CAPTION_LIMIT = 1024;
const MAX_LIST_BUTTONS = 15;
const SEND_DELAY_MS = 35;
const DRAFT_TTL_MS = 60 * 60 * 1000;

// Черновики акций до подтверждения: id → { text, entities, photo, link, createdAt }
const promoDrafts = new Map();

function show(ctx, built, keyboard, options = {}) {
  return renderScreen(ctx, built.text, { entities: built.entities, reply_markup: keyboard }, options);
}

function promoPreviewTitle(text) {
  const firstLine = String(text || '').split('\n').map(s => s.trim()).find(Boolean) || 'Акция';
  return firstLine.length > 36 ? `${firstLine.slice(0, 35).trim()}…` : firstLine;
}

// Достаём ссылку из сообщения админа: text_link / url-сущность или голый http(s)-URL в тексте
export function extractLink(text, entities = []) {
  for (const e of entities || []) {
    if (e.type === 'text_link' && e.url) return e.url;
    if (e.type === 'url' && e.url) return e.url;
    if (e.type === 'url') return text.slice(e.offset, e.offset + e.length);
  }
  const match = String(text || '').match(/https?:\/\/\S+/i);
  return match ? match[0].replace(/[),.!?;]+$/, '') : null;
}

// Убираем ссылку из текста, чтобы клики шли через кнопку (её мы считаем),
// а не через автоссылку в тексте. Смещения entities корректируем.
export function stripLinkFromText(text, entities, link) {
  if (!link) return { text, entities };
  const idx = String(text).indexOf(link);
  if (idx === -1) return { text, entities };

  const end = idx + link.length;
  const newText = text.slice(0, idx) + text.slice(end);
  // Если от акции осталась одна ссылка — не оставляем пустое сообщение
  if (newText.trim().length < 3) return { text, entities };

  const shift = link.length;
  const newEntities = (entities || [])
    .map(e => {
      const start = e.offset;
      const finish = e.offset + e.length;
      if (finish <= idx) return e;
      if (start >= end) return { ...e, offset: start - shift };
      return null; // пересекается с удалённой ссылкой
    })
    .filter(Boolean);

  return { text: newText, entities: newEntities };
}

function buildPromoPushContent(promo) {
  const r = rich()
    .bold('🎁 Акция').nl(2)
    .rich(promo.text, promo.entities)
    .nl(2)
    .italic('🔕 Не хочешь получать такие сообщения — отпишись кнопкой ниже или командой /stop_ads');
  return r.build(promo.photo ? CAPTION_LIMIT : 4096);
}

function buildPromoPushKeyboard(promo) {
  const kb = new InlineKeyboard();
  if (promo?.link) {
    kb.text('🔗 Показать ссылку', `promo:link:${promo.id}`).row();
  }
  kb.text('🔕 Отписаться от акций', 'promo:mute_push');
  return kb;
}

async function sendPromoMessage(api, chatId, promo, kb) {
  const built = buildPromoPushContent(promo);
  if (promo.photo) {
    try {
      return await api.sendPhoto(chatId, promo.photo, {
        caption: built.text,
        caption_entities: built.entities,
        reply_markup: kb,
      });
    } catch (_) {
      return await api.sendMessage(chatId, built.text, { entities: built.entities, reply_markup: kb });
    }
  }
  return await api.sendMessage(chatId, built.text, { entities: built.entities, reply_markup: kb });
}

// Массовая отправка акции всем подписанным жильцам
async function broadcastPromo(api, promo) {
  const recipients = getPromoRecipientIds();
  const kb = buildPromoPushKeyboard(promo);
  let sent = 0;
  let failed = 0;

  for (const recipientId of recipients) {
    try {
      await sendPromoMessage(api, recipientId, promo, kb);
      markPromoDelivered(recipientId, promo.id, 'broadcast');
      sent += 1;
    } catch (_) {
      failed += 1;
    }
    if (SEND_DELAY_MS > 0) {
      await new Promise(resolve => setTimeout(resolve, SEND_DELAY_MS));
    }
  }

  console.log(`🎁 [Promo #${promo.id}] Рассылка завершена: доставлено ${sent}/${recipients.length} (ошибок: ${failed})`);
  return { sent, failed, total: recipients.length };
}

// Показать новому жильцу актуальные акции, которые вышли после его регистрации
// (рассылка в тот момент ушла только тем, кто уже был в боте). Вызывается после /start.
export async function deliverActivePromosToUser(ctx) {
  const userId = ctx.from?.id;
  if (!userId) return;

  // Отписавшимся не навязываем: раздел и так доступен по кнопке
  if (isPromosMuted(userId)) return;

  const promos = getUndeliveredPromosForUser(userId, 3);
  if (promos.length === 0) return;

  for (const promo of promos) {
    try {
      await sendPromoMessage(ctx.api, userId, promo, buildPromoPushKeyboard(promo));
      markPromoDelivered(userId, promo.id, 'start');
    } catch (_) {
      // /start не должен падать из-за акции — повторим при следующем заходе
    }
  }
}

// ── Главный экран раздела ─────────────────────────────────

export async function showPromosHome(ctx) {
  const userId = ctx.from.id;
  const active = getActivePromos(MAX_LIST_BUTTONS);
  const muted = isPromosMuted(userId);
  const subsCount = getPromoSubscribersCount();

  const r = rich()
    .bold('🎁 Акции и скидки').nl(2)
    .plain('Скидки и акции от магазинов и сервисов прямо в личку — без спама, изредка:').nl()
    .plain('• старт акций и напоминания об окончании;').nl()
    .plain('• что выгодно брать и где подвох.')
    .nl(2).italic(`👥 Получают акции: ${subsCount} чел.`);

  const kb = new InlineKeyboard();
  if (active.length > 0) {
    r.nl(2).bold('📋 Актуальные акции:');
    for (const p of active) {
      kb.text(`🎁 ${promoPreviewTitle(p.text)}`, `promo:v:${p.id}`).row();
    }
  } else {
    r.nl(2).italic('Сейчас активных акций нет.');
  }

  kb.text(muted ? '🔕 Уведомления: ВЫКЛ (включить)' : '🔔 Уведомления: ВКЛ', 'promo:mute').row();
  kb.text('◀️ В главное меню', 'menu:main');

  return show(ctx, r.build(4096), kb);
}

promoComposer.callbackQuery('promo:home', async (ctx) => {
  await ctx.answerCallbackQuery();
  await showPromosHome(ctx);
});

// ── Переключение уведомлений ──────────────────────────────

promoComposer.callbackQuery('promo:mute', async (ctx) => {
  const userId = ctx.from.id;
  const nowMuted = !isPromosMuted(userId);
  setPromosMuted(userId, nowMuted);
  await ctx.answerCallbackQuery({
    text: nowMuted ? '🔕 Уведомления об акциях отключены' : '🔔 Уведомления об акциях включены!',
  });
  await showPromosHome(ctx);
});

promoComposer.callbackQuery('promo:mute_push', async (ctx) => {
  setPromosMuted(ctx.from.id, true);
  await ctx.answerCallbackQuery({
    text: '🔕 Отписался от акций. Включить обратно: главное меню → «Акции и скидки».',
    show_alert: true,
  });
  // Убираем кнопку отписки с этого сообщения
  const rows = ctx.callbackQuery.message?.reply_markup?.inline_keyboard;
  if (rows) {
    const filtered = rows
      .map(row => row.filter(b => b.callback_data !== 'promo:mute_push'))
      .filter(row => row.length > 0);
    await ctx.editMessageReplyMarkup({
      reply_markup: filtered.length ? { inline_keyboard: filtered } : undefined,
    }).catch(() => {});
  }
});

// ── Отписка/подписка командами ─────────────────────────────

promoComposer.command('stop_ads', async (ctx) => {
  if (ctx.chat?.type !== 'private') return;
  setPromosMuted(ctx.from.id, true);
  await renderScreen(ctx, '🔕 Акции отключены.\n\nВернуть можно в любой момент: главное меню → «Акции и скидки» → «Уведомления: ВКЛ».', {
    reply_markup: new InlineKeyboard()
      .text('🎁 Акции и скидки', 'promo:home').row()
      .text('🏠 В главное меню', 'menu:main'),
  });
});

promoComposer.command('ads_on', async (ctx) => {
  if (ctx.chat?.type !== 'private') return;
  setPromosMuted(ctx.from.id, false);
  await renderScreen(ctx, '🔔 Снова подписал тебя на акции!\n\nПришлю следующую рассылку, как только она появится.', {
    reply_markup: new InlineKeyboard().text('🏠 В главное меню', 'menu:main'),
  });
});

// ── Просмотр одной акции ──────────────────────────────────

promoComposer.callbackQuery(/^promo:v:(\d+)$/, async (ctx) => {
  const promo = getPromo(Number(ctx.match[1]));
  if (!promo || promo.status !== 'active') {
    await ctx.answerCallbackQuery({ text: 'Акция уже закрыта или устарела' });
    return showPromosHome(ctx);
  }
  await ctx.answerCallbackQuery();

  const r = rich()
    .bold('🎁 Акция').nl(2)
    .rich(promo.text, promo.entities);
  if (promo.published_at) {
    r.nl(2).italic(`Опубликовано · ${formatWhen(promo.published_at)}`);
  }

  const kb = new InlineKeyboard();
  if (promo.link) {
    kb.text('🔗 Показать ссылку', `promo:link:${promo.id}`).row();
  }
  if (isAdmin(ctx.from.id)) {
    kb.text('🗑 Закрыть акцию', `promo:close:${promo.id}`).row();
  }
  kb.text('◀️ К списку акций', 'promo:home');

  const limit = promo.photo ? CAPTION_LIMIT : 4096;
  return show(ctx, r.build(limit), kb, promo.photo ? { photo: promo.photo } : {});
});

promoComposer.callbackQuery(/^promo:close:(\d+)$/, async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.answerCallbackQuery({ text: '⛔ Только администратор', show_alert: true });
  closePromo(Number(ctx.match[1]));
  await ctx.answerCallbackQuery({ text: '✅ Акция закрыта' });
  await showPromosHome(ctx);
});

// Клик по «🔗 Показать ссылку»: пишем аналитику, показываем ссылку текстом и меняем кнопку на реальную
promoComposer.callbackQuery(/^promo:link:(\d+)$/, async (ctx) => {
  const promo = getPromo(Number(ctx.match[1]));
  if (!promo || !promo.link) {
    return ctx.answerCallbackQuery({ text: 'Ссылка недоступна', show_alert: true });
  }

  markPromoClick(ctx.from.id, promo.id);

  // 1. Кнопку-«обманку» меняем на настоящую ссылку
  const rows = ctx.callbackQuery.message?.reply_markup?.inline_keyboard || [];
  const keyboard = rows.map(row => row.map(btn =>
    btn.callback_data === `promo:link:${promo.id}`
      ? { text: '🔗 Открыть акцию', url: promo.link }
      : btn
  ));
  const markup = keyboard.length ? { inline_keyboard: keyboard } : undefined;

  // 2. И показываем саму ссылку в тексте, чтобы было понятно, что произошло
  const built = rich()
    .bold('🎁 Акция').nl(2)
    .rich(promo.text, promo.entities).nl(2)
    .plain(`🔗 ${promo.link}`)
    .build(promo.photo ? CAPTION_LIMIT : 4096);

  try {
    if (promo.photo) {
      await ctx.editMessageCaption(built.text, { caption_entities: built.entities, reply_markup: markup });
    } else {
      await ctx.editMessageText(built.text, { entities: built.entities, reply_markup: markup });
    }
  } catch (_) {
    // Сообщение могло устареть/измениться — клик всё равно уже посчитан
  }

  await ctx.answerCallbackQuery({ text: 'Ссылка теперь в сообщении 👇' });
});

// ── Превью и черновики перед отправкой ────────────────────

let draftSeq = 0;

export function createDraft({ text, entities = [], photo = null, link = null }) {
  const now = Date.now();
  for (const [id, d] of promoDrafts) {
    if (now - d.createdAt > DRAFT_TTL_MS) promoDrafts.delete(id);
  }
  const draft = { id: `d${now}${++draftSeq}`, text, entities, photo, link, createdAt: now };
  promoDrafts.set(draft.id, draft);
  return draft;
}

// Показать админу, как увидят сообщение пользователи, и спросить: разослать?
async function sendPromoPreview(ctx, draft) {
  const built = buildPromoPushContent(draft);
  const kb = new InlineKeyboard();
  if (draft.link) kb.text('🔗 Показать ссылку', `promo:pv_link:${draft.id}`).row();
  kb.text('🔕 Отписаться от акций', `promo:pv_noop:${draft.id}`);

  if (draft.photo) {
    await ctx.api.sendPhoto(ctx.from.id, draft.photo, {
      caption: built.text,
      caption_entities: built.entities,
      reply_markup: kb,
    });
  } else {
    await ctx.api.sendMessage(ctx.from.id, built.text, {
      entities: built.entities,
      reply_markup: kb,
    });
  }

  const count = getPromoSubscribersCount();
  const info = rich()
    .bold('👀 Превью акции').nl(2)
    .plain('Выше — как сообщение увидят жильцы.').nl()
    .plain(`Получателей: ${count}.`).nl()
    .plain(draft.link ? `Ссылка в кнопке: ${draft.link}` : 'Ссылки нет — будет только текст и кнопка «Отписаться».');
  const builtInfo = info.build(4096);

  return renderScreen(ctx, builtInfo.text, {
    entities: builtInfo.entities,
    reply_markup: new InlineKeyboard()
      .text(`🚀 Разослать (${count} чел.)`, `promo:send:${draft.id}`).row()
      .text('✖️ Отмена', `promo:cancel:${draft.id}`),
  });
}

// ── Создание рассылки (только админ) ──────────────────────

async function promptPromo(ctx) {
  setPendingInput(ctx.from.id, 'promo_create');
  return show(ctx, rich()
    .bold('🎁 Новая рассылка акции').nl(2)
    .plain('Пришлите одним сообщением текст акции (можно с фото и форматированием) — он уйдёт всем подписанным жильцам.').nl(2)
    .plain('Сначала покажу превью: разослать или отменить.').nl(2)
    .italic('Ссылку можно вставить в текст — бот спрячет её в кнопку «🔗 Показать ссылку», и клики по ней мы посчитаем.')
    .build(), new InlineKeyboard().text('✖️ Отмена', 'admin:main'));
}

promoComposer.callbackQuery('promo:new', async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.answerCallbackQuery({ text: '⛔ Доступ запрещён', show_alert: true });
  await ctx.answerCallbackQuery();
  await promptPromo(ctx);
});

promoComposer.command('promo', async (ctx) => {
  if (ctx.chat?.type !== 'private' || !isAdmin(ctx.from?.id)) return;
  const text = ctx.match?.trim();
  if (!text) {
    await promptPromo(ctx);
    return;
  }

  const link = extractLink(text);
  const stripped = stripLinkFromText(text, [], link);
  const draft = createDraft({ text: stripped.text, link });
  await sendPromoPreview(ctx, draft);
});

// Приём текста/фото новой акции после кнопки или /promo без текста
promoComposer.on(['message:photo', 'message:text'], async (ctx, next) => {
  if (ctx.chat?.type !== 'private' || !isAdmin(ctx.from?.id)) return next();
  const state = getPendingInput(ctx.from.id, 'promo_create');
  if (!state) return next();

  const msg = ctx.message;
  if (msg.text?.startsWith('/')) return next();

  const photo = msg.photo ? msg.photo[msg.photo.length - 1].file_id : null;
  const rawText = (msg.caption || msg.text || '').trim();
  const rawEntities = msg.caption ? msg.caption_entities : msg.entities;
  const entities = cleanEntities(rawEntities);

  if (rawText.length < 3) {
    return show(ctx, rich()
      .bold('🎁 Новая рассылка акции').nl(2)
      .plain('⚠️ Текст слишком короткий. Напишите хотя бы пару слов, можно с фото.')
      .build(), new InlineKeyboard().text('✖️ Отмена', 'admin:main'));
  }

  clearPendingInput(ctx.from.id);
  const link = extractLink(rawText, rawEntities);
  const stripped = stripLinkFromText(rawText, entities, link);
  const draft = createDraft({
    text: stripped.text,
    entities: stripped.entities,
    photo,
    link,
  });
  return sendPromoPreview(ctx, draft);
});

// ── Подтверждение/отмена из превью ────────────────────────

promoComposer.callbackQuery(/^promo:send:(d\d+)$/, async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.answerCallbackQuery({ text: '⛔ Доступ запрещён', show_alert: true });

  const draft = promoDrafts.get(ctx.match[1]);
  if (!draft || Date.now() - draft.createdAt > DRAFT_TTL_MS) {
    promoDrafts.delete(ctx.match[1]);
    return ctx.answerCallbackQuery({ text: 'Черновик устарел — начните заново', show_alert: true });
  }

  promoDrafts.delete(draft.id);
  await ctx.answerCallbackQuery({ text: '🚀 Рассылка запущена…' });
  await ctx.editMessageText('⏳ Отправляю акцию всем подписанным жильцам…').catch(() => {});

  const promo = createPromo({
    userId: ctx.from.id,
    authorName: 'Администратор',
    text: draft.text,
    entities: draft.entities,
    photo: draft.photo,
    link: draft.link,
  });

  const stats = await broadcastPromo(ctx.api, promo);
  await ctx.api.sendMessage(
    ctx.from.id,
    `✅ Акция #${promo.id} разослана: ${stats.sent} из ${stats.total} (ошибок: ${stats.failed})`,
    {
      reply_markup: new InlineKeyboard()
        .text('🗑 Закрыть акцию', `promo:close:${promo.id}`).row()
        .text('🎁 Открыть «Акции и скидки»', 'promo:home'),
    }
  ).catch(() => {});
});

promoComposer.callbackQuery(/^promo:cancel:(d\d+)$/, async (ctx) => {
  if (!isAdmin(ctx.from.id)) return ctx.answerCallbackQuery({ text: '⛔ Доступ запрещён', show_alert: true });
  promoDrafts.delete(ctx.match[1]);
  await ctx.answerCallbackQuery({ text: 'Отменено' });
  await ctx.editMessageText('❌ Акция не отправлена. Черновик удалён.', {
    reply_markup: new InlineKeyboard().text('◀️ В админку', 'admin:main'),
  }).catch(() => {});
});

// Кнопки в превью — только чтобы админ увидел, как это выглядит у пользователя
promoComposer.callbackQuery(/^promo:pv_link:(d\d+)$/, async (ctx) => {
  const draft = promoDrafts.get(ctx.match[1]);
  await ctx.answerCallbackQuery({
    text: draft?.link ? `Ссылка: ${draft.link}` : 'Ссылка не найдена',
    show_alert: true,
  });
});

promoComposer.callbackQuery(/^promo:pv_noop:(d\d+)$/, async (ctx) => {
  await ctx.answerCallbackQuery({ text: 'Это превью — кнопка заработает после отправки' });
});
