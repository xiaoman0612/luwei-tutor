// Unit tests for the outbound QQ image path: [CQ:image,file=...] normalization.
//
// Regression origin: 2026-10-12 08:42. The bot replied
//   [CQ:image,file=file:///D:/ds workpart/qq-images/y_xsin1x.png]
// and the picture never arrived (the text did). The old normalizer only stripped
// the `file://` prefix, leaving `/D:/...`, which `path.isAbsolute` accepted, so
// NapCat was handed a path that does not exist and dropped the image silently.
//
// Run: node dist/handlers/dsh-executor.image.test.mjs
import { existsSync } from 'node:fs'
import { absolutizeCqImages, normalizeCqImageFile, fileUrlToLocalPath } from './dsh-executor.js'

let pass = 0
let fail = 0
const check = (name, actual, expected) => {
  const ok = actual === expected
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`)
  if (!ok) console.log(`       expected ${JSON.stringify(expected)}\n       actual   ${JSON.stringify(actual)}`)
}
/** Hermetic existence oracle: only the listed paths exist. */
const only = (...paths) => {
  const set = new Set(paths.map((p) => p.toLowerCase()))
  return (p) => set.has(String(p).toLowerCase())
}
const run = (text, cwd, opts = {}) => absolutizeCqImages(text, cwd, { log: () => {}, ...opts })
const WIN = 'D:\\ds workpart'
const GRAPH = 'D:/ds workpart/qq-images/y_xsin1x.png'

// ── the exact payload that failed ───────────────────────────────────────────
console.log('-- 2026-10-12 08:42 的真实失败串 --')
{
  const live = '[CQ:image,file=file:///D:/ds workpart/qq-images/y_xsin1x.png]'
  check('file:///D:/ 被还原成盘符路径', run(live, WIN, { exists: only(GRAPH) }), `[CQ:image,file=${GRAPH}]`)
  // and with the real filesystem, because that file is still on disk here
  if (existsSync(GRAPH)) {
    check('真实文件系统:同一串仍然正确', run(live, WIN), `[CQ:image,file=${GRAPH}]`)
  } else {
    console.log('skip 真实文件系统检查(本机没有这张图)')
  }
}

// ── file:// URI 的各种形态 ──────────────────────────────────────────────────
console.log('\n-- file:// 形态 --')
check('POSIX 绝对路径', fileUrlToLocalPath('file:///home/student/a.png'), '/home/student/a.png')
check('Windows 盘符', fileUrlToLocalPath('file:///D:/x/a.png'), 'D:/x/a.png')
check('localhost 主机', fileUrlToLocalPath('file://localhost/D:/x/a.png'), 'D:/x/a.png')
check('UNC 主机共享', fileUrlToLocalPath('file://server/share/a.png'), '//server/share/a.png')
check('百分号转义被解码', fileUrlToLocalPath('file:///D:/ds%20workpart/a.png'), 'D:/ds workpart/a.png')
check('fragment 被去掉', fileUrlToLocalPath('file:///D:/a.png#frag'), 'D:/a.png')

// ── 归一化规则 ──────────────────────────────────────────────────────────────
console.log('\n-- 归一化 --')
check('裸绝对路径原样通过', run('[CQ:image,file=D:/ds workpart/a.png]', WIN, { exists: only('D:/ds workpart/a.png') }), '[CQ:image,file=D:/ds workpart/a.png]')
check('反斜杠绝对路径转正斜杠', run('[CQ:image,file=D:\\ds workpart\\a.png]', WIN, { exists: only('D:/ds workpart/a.png') }), '[CQ:image,file=D:/ds workpart/a.png]')
check('旧 bug 留下的 /D:/ 被修回', run('[CQ:image,file=/D:/ds workpart/a.png]', WIN, { exists: only('D:/ds workpart/a.png') }), '[CQ:image,file=D:/ds workpart/a.png]')
check('相对路径按 cwd 解析', run('[CQ:image,file=qq-images/a.png]', WIN, { exists: only('D:/ds workpart/qq-images/a.png') }), '[CQ:image,file=D:/ds workpart/qq-images/a.png]')
check('只写文件名时按 qq-images 找回', run('[CQ:image,file=a.png]', WIN, { exists: only('D:/ds workpart/qq-images/a.png') }), '[CQ:image,file=D:/ds workpart/qq-images/a.png]')
check('额外参数保持原顺序', run('[CQ:image,file=file:///D:/a.png,sub_type=0]', WIN, { exists: only('D:/a.png') }), '[CQ:image,file=D:/a.png,sub_type=0]')
check('file= 不在首位也能改写', run('[CQ:image,sub_type=0,file=file:///D:/a.png]', WIN, { exists: only('D:/a.png') }), '[CQ:image,sub_type=0,file=D:/a.png]')
check('http url 原样保留', run('[CQ:image,file=http://x/a.png]', WIN, { exists: only() }), '[CQ:image,file=http://x/a.png]')
check('base64 原样保留', run('[CQ:image,file=base64://AAAA]', WIN, { exists: only() }), '[CQ:image,file=base64://AAAA]')
check('入站图片码(带 url=)原样保留', run('[CQ:image,file=A4E1.png,sub_type=0,url=https://multimedia.nt.qq.com.cn/download?fileid=x]', WIN, { exists: only() }), '[CQ:image,file=A4E1.png,sub_type=0,url=https://multimedia.nt.qq.com.cn/download?fileid=x]')
check('NapCat 缓存哈希名交给 NapCat 自己解', run('[CQ:image,file=A4E1DE702FAB9CB34309F9E2523F493C.png]', WIN, { exists: only() }), '[CQ:image,file=A4E1DE702FAB9CB34309F9E2523F493C.png]')
check('短文件名仍然会被当成本地文件', run('[CQ:image,file=a.png]', WIN, { exists: only() }), '（图片发送失败:找不到本地文件 a.png,说一声我重新生成）')
check('空的 file= 不动它', run('[CQ:image,file=]', WIN, { exists: only() }), '[CQ:image,file=]')
check('没有 CQ 码时是恒等变换', run('就是一张图,没有码', WIN, { exists: only() }), '就是一张图,没有码')
check('非字符串输入安全', absolutizeCqImages(undefined, WIN), undefined)

// ── 找不到文件:不再静默 ────────────────────────────────────────────────────
console.log('\n-- 找不到文件 --')
{
  const live = '[CQ:image,file=file:///D:/ds workpart/qq-images/gone.png]'
  check('默认在回复里留可见说明', run(live, WIN, { exists: only() }), '（图片发送失败:找不到本地文件 gone.png,说一声我重新生成）')
  const logged = []
  absolutizeCqImages(live, WIN, { exists: only(), log: (m) => logged.push(m) })
  check('同时写一条 host 日志', logged.length === 1 && /发不出去/.test(logged[0]), true)
  check("onMissingImage:'keep' 保持原样", run(live, WIN, { exists: only(), onMissingImage: 'keep' }), live)
  check("onMissingImage:'strip' 整条删掉", run(`前面\n${live}\n后面`, WIN, { exists: only(), onMissingImage: 'strip' }), '前面\n\n后面')
}

// ── 多条码混合 ──────────────────────────────────────────────────────────────
console.log('\n-- 混合 --')
check(
  '好的修好、坏的留说明',
  run('看图\n[CQ:image,file=file:///D:/a.png]\n[CQ:image,file=file:///D:/b.png]', WIN, { exists: only('D:/a.png') }),
  '看图\n[CQ:image,file=D:/a.png]\n（图片发送失败:找不到本地文件 b.png,说一声我重新生成）',
)

// ── normalizeCqImageFile 直测 ───────────────────────────────────────────────
console.log('\n-- normalizeCqImageFile --')
check('remote 标记', normalizeCqImageFile('https://x/a.png', WIN, { exists: only() }).remote, true)
check('找不到时的 reason 带路径', normalizeCqImageFile('file:///D:/nope.png', WIN, { exists: only() }).reason, 'local file not found: D:/nope.png')

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'} — pass=${pass} fail=${fail}`)
if (fail > 0) process.exitCode = 1
