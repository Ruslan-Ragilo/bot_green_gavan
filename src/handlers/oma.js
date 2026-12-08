/**
 * «🛠 ОМА — акции и листовки» — раздел жильца:
 * обзор акций ОМА, полезные ссылки и слайдер страниц акционной листовки.
 */
import { Composer, InlineKeyboard } from 'grammy';
import { isAdmin } from '../../config.js';
import { getOmaData } from '../services/omaService.js';
import { logOmaEvent, OMA_EVENT } from '../db/repositories/omaStats.js';
import { rich } from '../utils/richText.js';
import { renderScreen } from '../utils/cleanChat.js';

export const omaComposer = new Composer();

const CAPTION_LIMIT = 1024;

function show(ctx, built, keyboard, options = {}) {
  return renderScreen(ctx, built.text, { entities: built.entities, reply_markup: keyboard }, options);
}

// Клики администратора в статистику не пишем, чтобы тесты не искажали отчёт для маркетинга
function track(ctx, type, page = null) {
  const userId = ctx.from?.id;
  if (!userId || isAdmin(userId)) return;
  logOmaEvent({ userId, type, page });
}

function wrapIndex(index, total) {
  return ((index % total) + total) % total;
}

export async function showOmaSection(ctx) {
  const data = getOmaData();
  const pagesCount = data.pages.length;

  const r = rich()
    .bold(data.title).nl(2)
    .plain(data.subtitle);

  if (data.promoText) {
    r.nl(2).plain(data.promoText);
  }

  if (pagesCount > 0) {
    r.nl(2).italic(`В листовке сейчас ${pagesCount} стр. — можно полистать прямо здесь.`);
  }

  const kb = new InlineKeyboard();
  if (pagesCount > 0) {
    kb.text(`📰 Смотреть листовку (${pagesCount} стр.)`, 'oma:open').row();
  }
  for (const link of data.links) {
    if (link?.label && link?.url) {
      kb.url(link.label, link.url).row();
    }
  }
  kb.text('◀️ В главное меню', 'menu:main');

  return show(ctx, r.build(4096), kb);
}

async function showOmaLeaflet(ctx, rawIndex = 0) {
  const data = getOmaData();
  const pages = data.pages;
  if (pages.length === 0) {
    return showOmaSection(ctx);
  }

  const total = pages.length;
  const idx = wrapIndex(rawIndex, total);
  const prevIdx = wrapIndex(idx - 1, total);
  const nextIdx = wrapIndex(idx + 1, total);

  const r = rich()
    .bold(`📰 ${data.leafletTitle}`).nl()
    .plain(`📄 Страница ${idx + 1} из ${total}`);

  if (data.leafletCaption) {
    r.nl(2).italic(data.leafletCaption);
  }

  const kb = new InlineKeyboard();
  if (total > 1) {
    kb.text('⬅️ Назад', `oma:l:${prevIdx}`)
      .text(`${idx + 1} / ${total}`, 'noop')
      .text('Вперёд ➡️', `oma:l:${nextIdx}`)
      .row();
  }
  if (total > 5) {
    const back5Idx = wrapIndex(idx - 5, total);
    const fwd5Idx = wrapIndex(idx + 5, total);
    kb.text('⏪ -5', `oma:l:${back5Idx}`)
      .text('⏮ 1', 'oma:l:0')
      .text('⏩ +5', `oma:l:${fwd5Idx}`)
      .row();
  }
  if (data.leafletUrl) {
    kb.url('🌐 Открыть на сайте ОМА', data.leafletUrl).row();
  }
  kb.text('◀️ В раздел ОМА', 'oma:home')
    .text('🏠 Меню', 'menu:main');

  return show(ctx, r.build(CAPTION_LIMIT), kb, { photo: pages[idx] });
}

omaComposer.command('oma', async (ctx) => {
  if (ctx.chat.type !== 'private') return;
  track(ctx, OMA_EVENT.VIEW_SECTION);
  await showOmaSection(ctx);
});

omaComposer.callbackQuery('oma:home', async (ctx) => {
  await ctx.answerCallbackQuery();
  track(ctx, OMA_EVENT.VIEW_SECTION);
  await showOmaSection(ctx);
});

omaComposer.callbackQuery('oma:open', async (ctx) => {
  await ctx.answerCallbackQuery();
  track(ctx, OMA_EVENT.VIEW_LEAFLET, 1);
  await showOmaLeaflet(ctx, 0);
});

omaComposer.callbackQuery(/^oma:l:(\d+)$/, async (ctx) => {
  await ctx.answerCallbackQuery();
  const idx = Number(ctx.match[1]);
  track(ctx, OMA_EVENT.FLIP_LEAFLET, idx + 1);
  await showOmaLeaflet(ctx, idx);
});
