/**
 * Кнопку могли нажать, пока бот перезапускался или был недоступен: Telegram в этом случае
 * отвечает «Bad Request: query is too old» на answerCallbackQuery, и обработчик падал
 * посреди работы (например, отписка применялась, а обновление клавиатуры — уже нет).
 *
 * Мидлвара делает ответ на callback «необязательным»: ошибка глушится, handler идёт дальше.
 */
export function safeCallbackAnswers(ctx, next) {
  if (ctx.callbackQuery) {
    const original = ctx.answerCallbackQuery.bind(ctx);
    ctx.answerCallbackQuery = (other, signal) => original(other, signal).catch(() => {});
  }
  return next();
}
