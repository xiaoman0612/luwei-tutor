# SymPy 计算与验算规范

本文件是 `advanced-math-tutoring` skill 的模块 1。**每次计算前先读它**,按这里的命令行与配方执行。

## 调用方式

脚本随 skill 一起安装,本机(Linux 容器)的绝对路径固定为:

```
/home/student/.dsh/.agent-presets/dsh-qq-math/skills/advanced-math-tutoring/scripts/mathcheck.py
```

> ⚠️ **本机注意**:解释器是 `python3`,shell 是 `bash`。旧 Windows 部署里的
> `powershell` 代码块与 `C:\...\Python312\python.exe` 绝对路径**在本机一律无效**
> (会报 command not found)——那些写法只属于历史文档,不要照抄,也不要试图去找那个解释器。

```bash
python3 /home/student/.dsh/.agent-presets/dsh-qq-math/skills/advanced-math-tutoring/scripts/mathcheck.py --task <任务> [参数...] [--json]
```

成功时打印结果并以退出码 `0` 结束;表达式无法解析或计算失败时打印 `ERROR: ...` 并以退出码 `1` 结束。
`sympy` 已随系统安装(apt 的 `python3-sympy`),无需 pip。

## 支持的 `--task`

| task | 必填参数 | 作用 |
|---|---|---|
| `simplify` | `--expr` | 化简表达式 |
| `expand` | `--expr` | 展开 |
| `factor` | `--expr` | 因式分解 |
| `solve` | `--expr` | 解方程 `expr = 0`(也可用 `--expr "x**2-1=0"` 形式) |
| `limit` | `--expr --var [--point]` | 求极限,`--point` 支持 `oo` / `-oo` / 数值,默认 `0` |
| `diff` | `--expr --var [--order]` | 求导,`--order` 默认 1 |
| `integrate` | `--expr --var [--lower --upper]` | 不定积分(不给上下限)或定积分 |
| `series` | `--expr --var [--point --order]` | 泰勒/洛朗展开,默认在 `0` 处展开 6 阶 |
| `sum` | `--expr --var [--lower --upper]` | 级数求和,上下限支持 `oo` |
| `dsolve` | `--expr --func` | 解常微分方程,如 `--expr "Eq(f(x).diff(x), f(x))" --func f` |
| `matrix` | `--matrix "[[1,2],[3,4]]" [--op det\|inv\|eigen\|rref\|rank\|transpose]` | 线性代数运算 |
| `check` | `--expr --expected` | 验算:判断 `expr` 与 `expected` 是否等价(核心防错手段) |
| `converge` | `--expr --var` | 判断级数/广义积分是否收敛 |

## 关键参数

- `--var x`:自变量,默认 `x`。
- `--point oo`:用 `oo` 表示无穷,**不要**写成 `inf` 或 `Infinity`。
- `--assumptions`:可选,形如 `"x>0,y real"`,用于避免 SymPy 给出分段讨论结果。
- `--expected`:配合 `--task check` 使用,判断两个表达式是否数学等价。

## 表达式写法

SymPy 语法,不是 LaTeX:

| 数学 | 写法 |
|---|---|
| x² | `x**2` |
| e^x | `exp(x)` |
| ln x | `log(x)` |
| log₁₀ x | `log(x, 10)` |
| sin/cos/tan | `sin(x)` / `cos(x)` / `tan(x)` |
| arcsin | `asin(x)` |
| √x | `sqrt(x)` |
| \|x\| | `Abs(x)` |
| ∞ | `oo` |
| π | `pi` |
| n 阶导 | `diff(f(x), x, n)` |
| 求和 | `Sum(1/n**2, (n, 1, oo))` |

## 标准配方

> 下面每条命令都写全绝对路径,可以**原样复制执行**(bash 里引号保持原样即可)。

### 极限(先判型,再算)

```bash
python3 /home/student/.dsh/.agent-presets/dsh-qq-math/skills/advanced-math-tutoring/scripts/mathcheck.py --task limit --expr "sin(x)/x" --var x --point 0
python3 /home/student/.dsh/.agent-presets/dsh-qq-math/skills/advanced-math-tutoring/scripts/mathcheck.py --task limit --expr "(1+1/x)**x" --var x --point oo
```

### 定积分与广义积分

```bash
python3 /home/student/.dsh/.agent-presets/dsh-qq-math/skills/advanced-math-tutoring/scripts/mathcheck.py --task integrate --expr "x*exp(-x)" --var x --lower 0 --upper oo
```

若返回 `Piecewise`,说明存在参数条件。读过 `--assumptions` 后重算,或把条件原样讲给学生。

### 级数收敛域(必查端点)

```bash
python3 /home/student/.dsh/.agent-presets/dsh-qq-math/skills/advanced-math-tutoring/scripts/mathcheck.py --task converge --expr "(x-1)**n/n" --var n
```

半径求完后,端点必须逐个回代原级数单独判定——脚本不代替这一步。

### 验算学生答案(最常用)

```bash
python3 /home/student/.dsh/.agent-presets/dsh-qq-math/skills/advanced-math-tutoring/scripts/mathcheck.py --task check --expr "diff(x**3*log(x),x)" --expected "3*x**2*log(x)+x**2"
```

输出 `EQUIVALENT` 才可以说"你的答案是对的"。

### 线性代数

```bash
python3 /home/student/.dsh/.agent-presets/dsh-qq-math/skills/advanced-math-tutoring/scripts/mathcheck.py --task matrix --matrix "[[2,1],[1,3]]" --op eigen
python3 /home/student/.dsh/.agent-presets/dsh-qq-math/skills/advanced-math-tutoring/scripts/mathcheck.py --task matrix --matrix "[[1,2],[2,4]]" --op det
```

`det = 0` 时**不要**继续求逆,先告诉学生矩阵奇异。

### 常微分方程

```bash
python3 /home/student/.dsh/.agent-presets/dsh-qq-math/skills/advanced-math-tutoring/scripts/mathcheck.py --task dsolve --expr "Eq(f(x).diff(x) - f(x), 0)" --func f
```

## 输出判读

- `verified: true`(或 `[--json]` 里的 `"verified": true`):结果经回代/等价性检查通过,可以下结论。
- `verified: false`:未通过校验。**不得**把它当作正确答案讲给学生,应改用其他方法重算或明确说明未能验证。
- 出现 `Piecewise` / `ConditionSet` / `Integral(...)` 原样返回:表示 SymPy 未求出闭式解。此时诚实说明"符号求解未给出闭式结果",再考虑数值近似(可用 `--task integrate` 配合数值方式)或换方法。
- 脚本报 `ERROR: ...` 或退出码 `1`:多半是表达式写法问题(如把 `oo` 写成 `inf`),按报错改写法重试一次;仍失败就改用其他方法,不要反复重试同一条命令。
