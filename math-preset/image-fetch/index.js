/**
 * image-fetch — an agent-side tool that turns a OneBot/QQ image URL into a
 * LOCAL FILE the agent can actually look at.
 *
 * Why this exists: `@yachangchang/dsh-qq-bridge@1.0.6` forwards an inbound QQ
 * image as a raw CQ code — `[CQ:image,file=xxx.png,url=https://...]` — and never
 * downloads the bytes (its dist has no media/attachment pipeline at all). A
 * text-only route therefore sees only an unreachable URL, cannot answer, and
 * was observed looping until it burned ~12k output tokens. `read_image` needs a
 * path, and `web_fetch` returns text, not binary.
 *
 * This tool closes that gap: the model passes the CQ `url=...` value (or any
 * image URL), the bytes are fetched server-side, written into the workspace,
 * and the returned `path` is handed straight to `read_image`.
 *
 * Two conditions must both hold for the agent to actually SEE a picture:
 *   1. the routed model must declare image input (`deepseek-flash`, not
 *      `deepseek-v4-pro`) — `read_image` refuses a text-only route; and
 *   2. this tool must have downloaded it to a local path.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join, extname } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'

/** Where downloaded pictures land, relative to the agent's working directory. */
const DEFAULT_DIR = 'qq-images'
/** Hard ceiling on a single download; QQ pictures are normally well under this. */
const DEFAULT_MAX_BYTES = 20 * 1024 * 1024
const FETCH_TIMEOUT_MS = 30_000

const EXT_BY_MIME = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/bmp': '.bmp',
}

/** Detect the real format from magic bytes; a mislabeled CDN header must not pick the wrong extension. */
function sniffExtension(bytes) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return '.png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return '.jpg'
  if (bytes.length >= 6 && bytes.subarray(0, 3).toString('latin1') === 'GIF') return '.gif'
  if (bytes.length >= 12 && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return '.webp'
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return '.bmp'
  return undefined
}

/**
 * Build the on-disk file name.
 *
 * The extension is ALWAYS the sniffed one, never the one QQ sent. QQ and its
 * CDN routinely serve a JPEG under a `.png` name, and DSH's `read_image`
 * validates the extension against the file's magic bytes and refuses the
 * mismatch:
 *   `cannot read "...png": the .png extension declares image/png, but the bytes
 *    use a different image format`
 * Saving under the as-sent name therefore turns every such picture into an
 * error the model has to work around by hand — measured 2026-10-13: ~7 wasted
 * steps (~30s) per picture turn spent on Copy-Item renames and a .NET/PIL
 * re-encode before it could finally look at the student's homework.
 * The stem is kept so the name still resembles what QQ sent.
 */
function safeName(raw, sniffedExt) {
  const base = (raw ?? '').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[._]+/, '')
  const stem = base ? base.slice(0, base.length - extname(base).length) : ''
  return stem ? `${stem}${sniffedExt}` : `img-${Date.now()}${sniffedExt}`
}

export const name = 'image-fetch'
export const inject = ['tools']

export function apply(ctx, config = {}) {
  const dir = config.dir ?? DEFAULT_DIR
  const maxBytes = config.maxBytes ?? DEFAULT_MAX_BYTES

  ctx.tools.register(
    defineTool({
      name: 'fetch_qq_image',
      description:
        'Download an image that came from QQ/OneBot into the local workspace, so it can then be read with ' +
        'read_image. Use this whenever a message contains [CQ:image,...,url=<URL>]: pass that url here, then ' +
        'call read_image on the returned path. Fails with a clear reason when the signed QQ URL has expired, ' +
        'in which case ask the user to resend the picture.',
      parameters: {
        url: { type: 'string', required: true, description: 'The url= value from the CQ:image code, or any http(s) image URL' },
        filename: { type: 'string', description: 'Optional preferred file name, e.g. the CQ file= value' },
      },
      output: {
        // DSH's schema checker requires additionalProperties stated explicitly
        // and does not support `required` (optionality is expressed by omitting
        // a key from `parameters`). Both mistakes fail registration at apply().
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            path: { type: 'string' },
            bytes: { type: 'number' },
            reason: { type: 'string' },
          },
          additionalProperties: false,
        },
        render: (_args, value) => {
          if (!value?.ok) {
            return [{ type: 'text', text: `fetch_qq_image failed: ${value?.reason ?? 'unknown error'}` }]
          }
          return [
            {
              type: 'text',
              text: `Downloaded OK (${value.bytes} bytes). Local path: ${value.path}\nNow call read_image with file_path="${value.path}".`,
            },
          ]        },
      },
      async execute(args, exec) {
        let parsed
        try {
          parsed = new URL(args.url)
        } catch {
          return { ok: false, reason: `not a valid URL: ${args.url}` }
        }
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          return { ok: false, reason: `unsupported protocol ${parsed.protocol}` }
        }

        let res
        try {
          res = await fetch(parsed, { signal: exec?.signal ?? AbortSignal.timeout(FETCH_TIMEOUT_MS) })
        } catch (err) {
          return { ok: false, reason: `network error: ${err instanceof Error ? err.message : String(err)}` }
        }
        if (!res.ok) {
          return { ok: false, reason: `HTTP ${res.status} — a signed QQ image URL usually expires within minutes; ask the user to resend the picture` }
        }

        const declared = Number(res.headers.get('content-length') ?? '0')
        if (declared > maxBytes) {
          return { ok: false, reason: `image is ${declared} bytes, over the ${maxBytes}-byte limit` }
        }

        const bytes = Buffer.from(await res.arrayBuffer())
        if (bytes.length === 0) return { ok: false, reason: 'empty response body' }
        if (bytes.length > maxBytes) {
          return { ok: false, reason: `image is ${bytes.length} bytes, over the ${maxBytes}-byte limit` }
        }

        const ext =
          sniffExtension(bytes) ??
          EXT_BY_MIME[String(res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()] ??
          '.png'

        // `cwd` must be set explicitly in the profile config. Without it this
        // falls back to process.cwd(), which for the QQ bridge host is the
        // PROFILE directory — not the agent's working directory. The picture
        // then lands somewhere the persona/SKILL never mention, and the model
        // spends extra steps copying it into the workspace by hand.
        const cwd = config.cwd ?? process.cwd()
        const outDir = isAbsolute(dir) ? dir : join(cwd, dir)
        await mkdir(outDir, { recursive: true })
        const file = join(outDir, `${Date.now()}-${safeName(args.filename, ext)}`)
        await writeFile(file, bytes)
        return { ok: true, path: file, bytes: bytes.length }
      },
    }),
  )
}
