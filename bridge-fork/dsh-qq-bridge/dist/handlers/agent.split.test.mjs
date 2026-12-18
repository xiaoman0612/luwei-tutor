// Unit tests for splitText: a long QQ reply is cut into several messages, but a
// [CQ:...] code must never be cut in half — half a code in each message means
// NapCat parses neither, and the picture disappears without any error.
//
// Run: node dist/handlers/agent.split.test.mjs
import { splitText } from './agent.js'

let pass = 0
let fail = 0
const check = (name, actual, expected) => {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  const ok = a === e
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`)
  if (!ok) console.log(`       expected ${e}\n       actual   ${a}`)
}
const checkTrue = (name, actual) => check(name, !!actual, true)
const allWithin = (parts, maxLen) => parts.every((p) => p.length <= maxLen)
const codesOf = (parts) => parts.flatMap((p) => p.match(/\[CQ:[^\]]*\]/g) ?? [])

console.log('-- 基本行为 --')
check('短文本不切', splitText('ping', 4500), ['ping'])
check('空串 → 空数组', splitText('', 4500), [])
check('maxLen<=0 不切', splitText('abc', 0), ['abc'])
checkTrue('长文本每段都不超长', allWithin(splitText(`${'甲'.repeat(200)}\n${'乙'.repeat(200)}`, 120), 120))
checkTrue('无边界时也能切完', splitText('x'.repeat(500), 100).join('') === 'x'.repeat(500))

console.log('\n-- CQ 码不能被劈开 --')
{
  const code = '[CQ:image,file=/tmp/x.png]'
  const text = `${'a'.repeat(35)}${code}${'b'.repeat(30)}`
  const parts = splitText(text, 40)
  checkTrue('每段都不超长', allWithin(parts, 40))
  check('码完整出现在恰好一段里', codesOf(parts).join('|'), code)
  check('没有残留的半截码', parts.some((p) => p.includes('[CQ:') && !p.includes(']')), false)
  check('内容没丢', parts.join(''), text)
}
{
  // 切点本来会落在码中间(码前面正好是逗号,原有逻辑会优先在逗号后切)
  const code = '[CQ:image,file=/D:/ds workpart/qq-images/y.png]'
  const text = `${'走'.repeat(30)},${code},${'完'.repeat(60)}`
  const parts = splitText(text, 60)
  checkTrue('每段都不超长(逗号切点)', allWithin(parts, 60))
  check('码仍然完整', codesOf(parts).join('|'), code)
  check('内容没丢', parts.join(''), text)
}
{
  // 码就在开头,且装得下 → 应该整码留在第一段
  const code = '[CQ:image,file=/D:/a.png]'
  const parts = splitText(`${code}${'后'.repeat(60)}`, 40)
  check('开头的码留在第一段', parts[0], code)
  checkTrue('每段都不超长(开头码)', allWithin(parts, 40))
}
{
  // 码本身比 maxLen 还长:只能硬切,但绝不能死循环
  const code = `[CQ:image,file=/D:/${'x'.repeat(60)}.png]`
  const parts = splitText(`${code}尾巴`, 20)
  checkTrue('超长码也能切完', allWithin(parts, 20))
  check('超长码内容没丢', parts.join(''), `${code}尾巴`)
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'} — pass=${pass} fail=${fail}`)
if (fail > 0) process.exitCode = 1
