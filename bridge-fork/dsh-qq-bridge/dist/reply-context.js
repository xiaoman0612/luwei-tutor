/**
 * Quoted-message resolution (local fork addition — not in upstream 1.0.6).
 *
 * WHY THIS EXISTS
 * The bridge only forwards the text of the message the user just sent. When a
 * student QUOTES an image and asks about it, the OneBot event is nothing but
 * `[CQ:reply,id=711379634]` (+ maybe `求这个定积分`), so the agent receives a
 * dangling reply marker and legitimately reports "我看不到被引用的题目". Verified
 * live: the quoted message is retrievable with `get_msg`, and it carries the
 * image url.
 *
 * WHAT IT DOES
 * Parse the reply id, fetch that message once, and render its content into the
 * payload the agent sees — text inline, and each image as an explicit `url=`
 * instruction so the agent can hand it to `fetch_qq_image` and then
 * `read_image`. The reply marker itself is removed, because it means nothing to
 * the model.
 *
 * Failure is non-fatal by design: a withdrawn or expired quoted message leaves
 * the original payload untouched, and the agent still sees the user's text.
 */

/** Where a reply marker hides: `[CQ:reply,id=123]` or `[CQ:reply,id="123"]`. */
const REPLY_RE = /\[CQ:reply,id=("?)(\d+)\1\]/i

/** How long we are willing to wait for the quoted message. */
export const DEFAULT_REPLY_TIMEOUT_MS = 5000

/** Cap on quoted text folded into the prompt. */
const MAX_QUOTED_TEXT = 1500

/**
 * Diagnostics. Off by default; set DSH_QQ_BRIDGE_DEBUG=1 to trace every reply
 * lookup. This exists because a failure in this path is invisible otherwise:
 * the turn still answers, it just answers without the quoted content, so the
 * only clue was the model saying "I can't see the quoted message".
 */
const DEBUG = () => process.env.DSH_QQ_BRIDGE_DEBUG === '1' || process.env.DSH_QQ_BRIDGE_DEBUG === 'true'
const trace = (...args) => {
  if (DEBUG()) console.log('[dsh-qq-bridge:reply]', ...args)
}

/** Cache of resolved ids, so a repeated quote of the same message costs nothing. */
const CACHE_MAX = 100

/** Extract the quoted message id, or undefined when there is no reply segment. */
export function parseReplyId(rawMessage) {
  if (typeof rawMessage !== 'string') return undefined
  const m = rawMessage.match(REPLY_RE)
  return m ? m[2] : undefined
}

/** Remove the reply marker(s) from a payload. */
export function stripReplyMarkers(rawMessage) {
  if (typeof rawMessage !== 'string') return ''
  return rawMessage.replace(new RegExp(REPLY_RE.source, 'gi'), ' ').replace(/\s+/g, ' ').trim()
}

/**
 * Render a fetched OneBot message into the context block the agent reads.
 * @returns `{ text, images }`
 */
export function renderQuoted(message) {
  const segments = Array.isArray(message) ? message : []
  const texts = []
  const images = []
  for (const seg of segments) {
    if (!seg || typeof seg !== 'object') continue
    if (seg.type === 'text' && seg.data?.text) {
      texts.push(String(seg.data.text))
    } else if (seg.type === 'image') {
      const url = seg.data?.url ?? seg.url
      const file = seg.data?.file ?? seg.file
      if (url) images.push({ url: String(url), file: file ? String(file) : undefined })
    } else if (seg.type === 'face' && seg.data?.raw) {
      texts.push(`[表情:${seg.data.raw}]`)
    }
  }
  let text = texts.join(' ').replace(/\s+/g, ' ').trim()
  if (text.length > MAX_QUOTED_TEXT) text = `${text.slice(0, MAX_QUOTED_TEXT)}…（已截断）`
  return { text, images }
}

/**
 * Build a resolver bound to one OneBot client.
 *
 * @param options.getMsg async (id) => the OneBot `get_msg` response
 * @param options.timeoutMs per-lookup deadline
 * @param options.logger optional `{ warn }`
 * @returns `{ resolve(rawMessage) }` -> `{ quoted, replyId }` or undefined
 */
export function createReplyResolver(options = {}) {
  const getMsg = options.getMsg
  const timeoutMs = Number(options.timeoutMs ?? DEFAULT_REPLY_TIMEOUT_MS)
  const logger = options.logger ?? { warn: () => {} }
  const cache = new Map()

  function withTimeout(promise, ms) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`get_msg timed out after ${ms}ms`)), ms)
      promise.then(
        (v) => { clearTimeout(timer); resolve(v) },
        (e) => { clearTimeout(timer); reject(e) },
      )
    })
  }

  return {
    /**
     * Resolve the quoted message of one raw payload.
     * @returns `{ replyId, quoted: { text, images } }`, or undefined when there
     *          is no reply marker or the lookup failed.
     */
    async resolve(rawMessage) {
      const replyId = parseReplyId(rawMessage)
      if (replyId === undefined) return undefined
      if (typeof getMsg !== 'function') {
        trace('no getMsg capability; cannot resolve', replyId)
        return undefined
      }

      if (cache.has(replyId)) {
        const cached = cache.get(replyId)
        trace(`cache hit id=${replyId} -> ${cached === null ? 'miss' : 'hit'}`)
        return cached === null ? undefined : { replyId, quoted: cached }
      }

      try {
        trace(`get_msg id=${replyId} …`)
        const res = await withTimeout(Promise.resolve(getMsg(replyId)), timeoutMs)
        trace(`get_msg id=${replyId} status=${res?.status} retcode=${res?.retcode} hasData=${!!res?.data}`)
        if (!res || res.status !== 'ok' || !res.data) {
          cache.set(replyId, null)
          return undefined
        }
        const quoted = renderQuoted(res.data.message)
        trace(`rendered id=${replyId} text=${JSON.stringify(quoted.text).slice(0, 80)} images=${quoted.images.length} rawType=${Array.isArray(res.data.message) ? 'array' : typeof res.data.message}`)
        if (quoted.text === '' && quoted.images.length === 0) {
          cache.set(replyId, null)
          return undefined
        }
        if (cache.size >= CACHE_MAX) {
          const oldest = cache.keys().next().value
          if (oldest !== undefined) cache.delete(oldest)
        }
        cache.set(replyId, quoted)
        return { replyId, quoted }
      } catch (err) {
        // A withdrawn/expired quoted message must not break the turn.
        logger.warn?.(`[dsh-qq-bridge] quoted message ${replyId} unavailable: ${err instanceof Error ? err.message : String(err)}`)
        cache.set(replyId, null)
        return undefined
      }
    },
    /** Exposed for tests. */
    get cacheSize() {
      return cache.size
    },
  }
}

/**
 * Fold a resolved quote into the payload the agent receives.
 *
 * The user's OWN words come first and are ALWAYS kept — an earlier version
 * pushed only the quoted text, silently deleting the student's actual question.
 * Quoted content is context and is clearly delimited as such.
 *
 * The image instruction is deliberately explicit: the model must fetch the
 * bytes with its own tool, and naming the exact argument avoids a guessing
 * loop. Signed QQ urls expire within minutes, hence the resend fallback.
 */
export function composePayloadWithQuote(payload, quoted) {
  const lines = []
  const words = String(payload ?? '').trim()
  if (words) lines.push(words)

  const qtext = String(quoted?.text ?? '').trim()
  if (qtext) {
    lines.push('')
    lines.push('[用户引用的消息内容]')
    lines.push(qtext)
  }

  const images = Array.isArray(quoted?.images) ? quoted.images : []
  if (images.length > 0) {
    lines.push('')
    lines.push(`[被引用的图片 ×${images.length}]`)
    images.forEach((img, i) => {
      lines.push(`图片 ${i + 1}: url=${img.url}`)
    })
    lines.push('要看这些图,请对上面的 url 调用 fetch_qq_image,再对返回的 path 调用 read_image。')
    lines.push('若 fetch_qq_image 报过期或取不到,就请用户重新发一次图片。')
  }

  return lines.join('\n').trim()
}
