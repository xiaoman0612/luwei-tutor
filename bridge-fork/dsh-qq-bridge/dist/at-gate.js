/**
 * Group @-mention gate (local fork addition — not in upstream 1.0.6).
 *
 * WHY THIS EXISTS
 * Upstream only whitelists the *sender*: `AccessGate.allow()` is
 * `evt.user_id === adminQq || allowlist.includes(evt.user_id)`. In a group that
 * means any allowlisted member triggers the agent on every message they send,
 * whether or not the bot was addressed — there is no mention check anywhere in
 * the bridge. In a busy group that burns quota on unrelated chatter.
 *
 * WHAT IT DOES (group messages only)
 *   1. `@bot 求极限 x`       -> mention stripped, question answered.
 *   2. `@bot` (nothing else) -> NOT sent to the agent; instead it opens a short
 *      window so the SAME person's next message in the SAME group is accepted
 *      without repeating the mention. This is the natural phone-QQ flow: @ once,
 *      then type the question. The window is consumed by the first message that
 *      uses it, and expires on its own, so an old @ can never authorise a
 *      question asked minutes later.
 *   3. no mention and no open window -> dropped silently, exactly as an
 *      unlisted sender would be.
 * Private messages are never gated.
 *
 * MENTION FORMS ACCEPTED (earliest match wins)
 *   [CQ:at,qq=1000000001]      CQ string format
 *   [CQ:at,qq="1000000001"]    quoted variant
 *   [CQ:at,qq='1000000001']    single-quoted variant
 *   [CQ:at,qq=all]             @全体成员
 *   @1000000001                NapCat array format already reduced to text
 */

/** How long a bare `@bot` keeps the door open for the follow-up message. */
export const DEFAULT_FOLLOWUP_TTL_MS = 5 * 60 * 1000

/** Upper bound on remembered windows, so a flood cannot grow the map forever. */
const MAX_PENDING = 500

/** Build the mention markers that count as addressing the bot. */
export function mentionMarkers(botQq, aliases = []) {
  const qq = String(botQq ?? '').trim()
  const out = []
  if (qq) {
    out.push(
      `[CQ:at,qq=${qq}]`,
      `[CQ:at,qq="${qq}"]`,
      `[CQ:at,qq='${qq}']`,
      `[CQ:at,qq=all]`,
      `@${qq}`,
    )
  }
  for (const a of aliases) {
    const name = String(a ?? '').trim()
    if (name) out.push(`@${name}`)
  }
  return out
}

/**
 * Does the STRUCTURED message array mention the bot?
 *
 * This is the authoritative test. String matching on `raw_message` proved
 * unreliable in practice: NapCat renders a mention to the user as `@璐微`
 * (the nickname), while `raw_message` carries the QQ number — and a real
 * capture showed the mention sitting after the text. The array carries
 * `{ type: 'at', data: { qq: '<number>' } }` regardless of how the text is
 * rendered, so the gate prefers it whenever it is present.
 *
 * @returns true when an `at` segment targets the bot (or `all`).
 */
export function arrayMentionsBot(message, botQq) {
  const qq = String(botQq ?? '').trim()
  if (!qq || !Array.isArray(message)) return false
  return message.some((seg) => {
    if (!seg || seg.type !== 'at') return false
    const target = String(seg.data?.qq ?? seg.qq ?? '').trim()
    return target === qq || target === 'all'
  })
}

/**
 * Remove EVERY mention marker from a message and return the surrounding text.
 *
 * Dropping "everything before the first mention" was WRONG: in a real group
 * message the mention is often at the END (`ping[CQ:at,qq=1000000001]`,
 * captured live from NapCat), and on phone QQ a user may type the question
 * first. The mention is punctuation to delete, not a boundary. Only when
 * nothing but mentions remains is the message "empty".
 *
 * @returns `{ mentioned, text }`; `text` is trimmed and mention-free.
 */
export function stripAllMentions(rawMessage, botQq, options = {}) {
  const raw = typeof rawMessage === 'string' ? rawMessage : ''
  const markers = mentionMarkers(botQq, options.aliases)

  // The structured array is authoritative when available.
  const viaArray = options.message !== undefined ? arrayMentionsBot(options.message, botQq) : false

  if (!raw) return { mentioned: viaArray, text: '' }
  if (markers.length === 0 && !viaArray) return { mentioned: false, text: raw.trim() }

  let text = raw
  let mentioned = viaArray
  // Repeat until stable: a message may mention the bot more than once.
  for (let guard = 0; guard < 20; guard += 1) {
    let removed = false
    for (const m of markers) {
      if (text.includes(m)) {
        text = text.replaceAll(m, ' ')
        mentioned = true
        removed = true
      }
    }
    if (!removed) break
  }

  let cleaned = text.replace(/\s+/g, ' ').trim()

  // The array said we were mentioned but no textual marker matched (NapCat
  // rendered it as `@nickname`, or the marker lived only in the array). Drop a
  // leading/trailing bare `@...` token so the payload is not left as `@璐微 ping`.
  if (viaArray && cleaned) {
    cleaned = cleaned.replace(/^@\S+\s*/, '').replace(/\s*@\S+$/, '').trim()
  }

  return { mentioned, text: cleaned }
}

/**
 * Find the first mention in a message and return whatever follows it.
 * @returns `{ mentioned: true, rest }` when the bot was addressed, else
 *          `{ mentioned: false }`. `rest` is already trimmed.
 */
export function matchMention(rawMessage, botQq) {
  const raw = typeof rawMessage === 'string' ? rawMessage : ''
  const markers = mentionMarkers(botQq)
  if (!raw || markers.length === 0) return { mentioned: false }

  let at = -1
  let marker = ''
  for (const m of markers) {
    const i = raw.indexOf(m)
    // Earliest mention wins; ties resolve to the first marker tested.
    if (i >= 0 && (at < 0 || i < at)) {
      at = i
      marker = m
    }
  }
  if (at < 0) return { mentioned: false }
  return { mentioned: true, rest: raw.slice(at + marker.length).trim() }
}

/**
 * Stateless helper: the payload with the mention(s) removed, or undefined when
 * the bot was not addressed. Reads well in tests and is the whole story when no
 * follow-up window is in play.
 */
export function stripMention(rawMessage, botQq) {
  const hit = stripAllMentions(rawMessage, botQq)
  return hit.mentioned ? hit.text : undefined
}

/** Identity of a follow-up window: one person inside one group. */
function windowKey(evt) {
  return `${evt?.group_id ?? ''}:${evt?.user_id ?? ''}`
}

/**
 * Build a stateful group gate.
 *
 * @param options.ttlMs how long a bare mention keeps the window open
 * @param options.now injectable clock, for tests
 * @returns `{ decide(evt, botQq), sweep(), size }` where decide returns
 *          `{ action: 'pass', payload, via }` or `{ action: 'drop', reason }`.
 */
export function createMentionGate(options = {}) {
  const ttlMs = Number(options.ttlMs ?? DEFAULT_FOLLOWUP_TTL_MS)
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  /** Plain-text aliases (`@nickname`) that also count as addressing the bot. */
  const aliases = Array.isArray(options.aliases) ? options.aliases : []
  /** key -> expiry timestamp */
  const pending = new Map()

  function sweep(t) {
    for (const [k, exp] of pending) {
      if (exp <= t) pending.delete(k)
    }
  }

  function remember(key, t) {
    // Cheap bound: drop the oldest insertion when full (Map preserves order).
    if (pending.size >= MAX_PENDING) {
      const oldest = pending.keys().next().value
      if (oldest !== undefined) pending.delete(oldest)
    }
    pending.set(key, t + ttlMs)
  }

  return {
    /** Number of live windows; exposed for tests and diagnostics. */
    get size() {
      return pending.size
    },
    /**
     * Decide what to do with one group event.
     * @param evt the raw OneBot frame
     * @param botQq the logged-in QQ number
     */
    decide(evt, botQq) {
      const t = now()
      const key = windowKey(evt)
      // Remove mentions from anywhere in the message, keeping the text on BOTH
      // sides: `ping[CQ:at,qq=bot]` must yield `ping`, and so must
      // `[CQ:at,qq=bot] ping`. The structured `message` array is consulted first
      // because it is the only reliable signal when NapCat renders the mention
      // by nickname.
      const hit = stripAllMentions(evt?.raw_message, botQq, { message: evt?.message, aliases })

      if (hit.mentioned) {
        // This message speaks for itself: clear any earlier window.
        pending.delete(key)
        if (hit.text === '') {
          // Bare "@bot": open the follow-up window, send the agent nothing.
          remember(key, t)
          return { action: 'drop', reason: 'mention-without-content' }
        }
        return { action: 'pass', payload: hit.text, via: 'mention' }
      }

      const exp = pending.get(key)
      if (exp !== undefined) {
        if (exp > t) {
          pending.delete(key) // one-shot: the window is consumed
          const payload = typeof evt?.raw_message === 'string' ? evt.raw_message.trim() : ''
          if (payload === '') return { action: 'drop', reason: 'empty-followup' }
          return { action: 'pass', payload, via: 'followup' }
        }
        pending.delete(key)
      }

      return { action: 'drop', reason: 'no-mention' }
    },
    /** Drop expired entries now; the router calls this opportunistically. */
    sweep() {
      sweep(now())
    },
  }
}

/** Convenience wrapper for callers that need only the payload, not the reason. */
export function gateGroupMention(evt, botQq) {
  const d = createMentionGate().decide(evt, botQq)
  return d.action === 'pass' ? d.payload : undefined
}
