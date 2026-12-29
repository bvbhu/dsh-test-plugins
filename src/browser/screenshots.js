import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PLUGIN_DIR } from './keys.js'

export const SCREENSHOT_DIR = join(PLUGIN_DIR, '.state', 'screenshots')

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

/**
 * Save a BrowserSkill screenshot (base64 PNG) into the plugin's gitignored
 * `.state/screenshots/` directory and, when the host has an attachment store,
 * attach it so the tool result can show the image to the model directly.
 * A failed attachment is not fatal: the PNG path is still returned.
 */
export function createScreenshotSink({ ctx, logger } = {}) {
  return async function saveScreenshot({ png, width, height, step, phase, prefix = 'task' } = {}) {
    const data = Buffer.from(String(png || ''), 'base64')
    if (!data.length) throw new Error('empty screenshot payload')
    await mkdir(SCREENSHOT_DIR, { recursive: true })
    const name = `${prefix}-${stamp()}-${phase}-${step}.png`
    const path = join(SCREENSHOT_DIR, name)
    await writeFile(path, data)
    const record = {
      step,
      phase,
      path,
      name,
      mediaType: 'image/png',
      width: Number(width) || 0,
      height: Number(height) || 0,
      bytes: data.length,
      attached: false,
    }
    const attachments = ctx?.get?.('attachments')
    if (attachments?.saveImage) {
      try {
        const ref = await attachments.saveImage({ data, mediaType: 'image/png', name })
        record.attached = true
        record.attachment = {
          attachmentId: ref.attachmentId,
          mediaType: ref.mediaType,
          bytes: ref.bytes,
          width: ref.width,
          height: ref.height,
          ...(ref.name ? { name: ref.name } : {}),
        }
      } catch (error) {
        logger?.warn?.(`[browserskill-decision] attach screenshot failed: ${error?.message || error}`)
      }
    }
    return record
  }
}
