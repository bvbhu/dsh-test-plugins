/**
 * Engine catalogue for reverse image search.
 *
 * Configuration lives in the plugin's DSH Config (`src/config.mjs`); this file
 * only describes the engines and their defaults. It writes no settings file.
 */

export const ENGINE_IDS = ['saucenao', 'iqdb', 'tracemoe', 'ascii2d', 'yandex', 'lens']

/**
 * needs: 'bytes' = the image body is uploaded; 'url' = the engine can only be
 * handed a public image URL.
 * defaultOn is what a fresh install uses: ascii2d needs a browser-grade session
 * and is reset in some networks, Yandex/Lens sit behind CAPTCHA/blocking.
 */
export const ENGINES = [
  {
    id: 'saucenao',
    label: 'SauceNAO',
    needs: 'bytes',
    defaultOn: true,
    scale: 'similarity',
    note: 'pixiv / twitter / danbooru index; best for 2D artwork. Anonymous HTML endpoint unless a SauceNAO API key is configured.',
  },
  {
    id: 'iqdb',
    label: 'iqdb',
    needs: 'bytes',
    defaultOn: true,
    scale: 'similarity',
    note: 'anime image boards (danbooru / konachan / yande.re / zerochan / e-shuushuu).',
  },
  {
    id: 'tracemoe',
    label: 'trace.moe',
    needs: 'bytes',
    defaultOn: true,
    scale: 'similarity',
    note: 'animation frames only; identifies the episode and timestamp.',
  },
  {
    id: 'ascii2d',
    label: 'ascii2d',
    needs: 'bytes',
    defaultOn: false,
    scale: 'similarity',
    note: 'Japanese image boards; needs a first-page cookie and is reset in some networks.',
  },
  {
    id: 'yandex',
    label: 'Yandex Images',
    needs: 'url',
    defaultOn: false,
    scale: 'none',
    note: 'widest coverage, URL input only, frequently CAPTCHA-blocked.',
  },
  {
    id: 'lens',
    label: 'Google Lens',
    needs: 'url',
    defaultOn: false,
    scale: 'none',
    note: 'URL input only, often blocked without a browser session or proxy.',
  },
]

export const ENGINE_MAP = new Map(ENGINES.map((engine) => [engine.id, engine]))
