/**
 * Данные раздела «ОМА — акции и листовки».
 * Читаются из data/oma_leaflet.json и автоматически подхватываются при изменении файла.
 */
import fs from 'node:fs';
import path from 'node:path';

const DATA_FILE = path.resolve(process.cwd(), 'data', 'oma_leaflet.json');

export const DEFAULT_OMA_DATA = {
  title: '🛠 ОМА — акции и листовки',
  subtitle: 'Актуальная акционная листовка ОМА: скидки на товары для ремонта, дома, дачи и обустройства квартиры.',
  promoText: '',
  leafletTitle: 'Акционная листовка ОМА',
  leafletCaption: 'Цены и наличие товаров уточняйте на сайте oma.by или в магазинах ОМА.',
  leafletUrl: 'https://www.oma.by/listovka/',
  links: [
    { label: '🌐 Листовка на сайте ОМА', url: 'https://www.oma.by/listovka/' },
    { label: '🏬 Каталог на oma.by', url: 'https://www.oma.by/' },
  ],
  pages: [],
  lastUpdated: null,
};

let cached = null;
let cachedMtimeMs = -1;

/**
 * Возвращает актуальные данные раздела ОМА (с автоперезагрузкой при правке JSON)
 */
export function getOmaData() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const stat = fs.statSync(DATA_FILE);
      if (cached && stat.mtimeMs === cachedMtimeMs) return cached;

      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf-8'));
      cached = {
        ...DEFAULT_OMA_DATA,
        ...parsed,
        links: Array.isArray(parsed.links) ? parsed.links : DEFAULT_OMA_DATA.links,
        pages: Array.isArray(parsed.pages) ? parsed.pages.filter(Boolean) : [],
      };
      cachedMtimeMs = stat.mtimeMs;
      return cached;
    }
  } catch (err) {
    console.error('[OMA] Ошибка чтения oma_leaflet.json:', err.message);
  }

  return cached || DEFAULT_OMA_DATA;
}
