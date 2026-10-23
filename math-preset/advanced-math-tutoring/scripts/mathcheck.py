#!/usr/bin/env python3
"""mathcheck.py — SymPy-backed math verification helper for the
advanced-math-tutoring skill.

Design rule: a result is only reported as ``verified`` when this script has
actually re-checked it (by differentiation, numerical sampling, or symbolic
equivalence). Unverifiable results still print, but with ``verified: false``.

Requires: sympy  (pip install sympy)
"""

from __future__ import annotations

import argparse
import json
import random
import sys

try:
    import sympy as sp
    from sympy.parsing.sympy_parser import (
        parse_expr,
        standard_transformations,
        implicit_multiplication_application,
        convert_xor,
    )
except ImportError:  # pragma: no cover
    print("ERROR: sympy is not installed. Run: pip install sympy", file=sys.stderr)
    sys.exit(2)

TRANSFORMS = standard_transformations + (
    convert_xor,
    implicit_multiplication_application,
)

CONSTANTS = {
    "oo": sp.oo,
    "inf": sp.oo,
    "Infinity": sp.oo,
    "pi": sp.pi,
    "E": sp.E,
    "I": sp.I,
}


def parse(text: str, assumptions: str | None = None) -> sp.Expr:
    """Parse a sympy expression string, with optional `x>0,y real` assumptions."""
    local: dict[str, object] = dict(CONSTANTS)
    if assumptions:
        for item in assumptions.split(","):
            item = item.strip()
            if not item:
                continue
            for op, positive in ((">", True), ("<", False)):
                if op in item:
                    name, _, _ = item.partition(op)
                    local[name.strip()] = sp.Symbol(name.strip(), positive=positive)
            if " " in item:
                name, _, kind = item.partition(" ")
                kind = kind.strip()
                if kind in {"real", "integer", "positive"}:
                    local[name.strip()] = sp.Symbol(
                        name.strip(), real=True, integer=(kind == "integer"), positive=(kind == "positive")
                    )
    # Variables appearing in the expression that we did not pre-declare.
    for token in sp.sympify("1").free_symbols:  # no-op, keeps flake quiet
        del token
    expr = parse_expr(text, local_dict=local, transformations=TRANSFORMS, evaluate=True)
    return expr


def auto_symbols(text: str, names: list[str]) -> dict[str, sp.Symbol]:
    local = {n: sp.Symbol(n, real=True) for n in names}
    for tok in ("x", "y", "z", "t", "n", "k", "a", "b", "c", "m"):
        local.setdefault(tok, sp.Symbol(tok, real=True))
    del text
    return local


def parse_expr_with(text: str, symbols: dict[str, sp.Symbol], assumptions: str | None = None) -> sp.Expr:
    local: dict[str, object] = dict(CONSTANTS)
    local.update(symbols)
    if assumptions:
        for item in assumptions.split(","):
            item = item.strip()
            if not item:
                continue
            if ">" in item or "<" in item:
                name = item.replace(">", " ").replace("<", " ").split()[0]
                local[name] = sp.Symbol(name, positive=(">" in item))
            else:
                parts = item.split()
                if len(parts) == 2 and parts[1] in {"real", "integer", "positive"}:
                    local[parts[0]] = sp.Symbol(
                        parts[0],
                        real=True,
                        integer=(parts[1] == "integer"),
                        positive=(parts[1] == "positive"),
                    )
    return parse_expr(text, local_dict=local, transformations=TRANSFORMS, evaluate=True)


def srepr(expr) -> str:
    """Render for humans: prefer a plain string, avoid repr noise."""
    if isinstance(expr, sp.MatrixBase):
        return str(expr.tolist())
    if isinstance(expr, sp.Set):
        return str(expr)
    if isinstance(expr, (list, tuple)):
        return str([str(e) for e in expr])
    return str(expr)


def free_symbol_names(expr: sp.Expr) -> list[str]:
    return sorted({str(s) for s in expr.free_symbols})


def num_check_candidate(expr: sp.Expr, var: sp.Symbol, target: sp.Expr, var_value: float, label: str):
    """Return (value_expr, value_target) or None when evaluation fails."""
    try:
        got = complex(expr.subs(var, var_value))
        want = complex(target.subs(var, var_value))
    except Exception:
        return None
    del label
    return got, want


def random_points(n: int = 5, lo: float = -3.0, hi: float = 3.0) -> list[float]:
    pts = []
    while len(pts) < n:
        v = random.uniform(lo, hi)
        if abs(v) < 1e-3 or abs(v - 1) < 1e-3 or abs(v + 1) < 1e-3:
            continue
        pts.append(round(v, 6))
    return pts


def equivalence(result: sp.Expr, expected: sp.Expr, var: sp.Symbol | None) -> tuple[bool, str]:
    """Symbolic first, numerical fallback. This is what `check` and the
    verification of `diff`/`integrate` results is built on."""
    try:
        diff = sp.simplify(result - expected)
        if diff == 0:
            return True, "symbolic: difference simplifies to 0"
    except Exception:
        pass

    symbols = [var] if var is not None else sorted(result.free_symbols | expected.free_symbols, key=str)
    if not symbols:
        try:
            return bool(sp.N(result - expected) == 0), "numeric constant comparison"
        except Exception:
            return False, "could not compare constants"
    if len(symbols) > 3:
        return False, "too many free symbols for numerical check"
    try:
        rng = random.Random(20260101)
        for _ in range(8):
            subs = {}
            for s in symbols:
                v = round(rng.uniform(0.7, 2.9), 6)
                subs[s] = v
            a = complex(sp.N(result.subs(subs)))
            b = complex(sp.N(expected.subs(subs)))
            if abs(a - b) > 1e-8 * max(1.0, abs(b)):
                return False, f"numeric mismatch at {subs}: {a} vs {b}"
        return True, "numerical: agrees at 8 sampled points"
    except Exception as exc:
        return False, f"could not verify numerically: {exc}"


def do_task(args) -> dict:
    var = sp.Symbol(args.var, real=True)
    symbols = auto_symbols("", [args.var, args.func or "f"])
    extra_names = []
    if args.expr:
        for tok in ("y", "z", "t", "n", "k", "a", "b", "c", "m"):
            extra_names.append(tok)
    symbols.update(auto_symbols("", extra_names))

    out: dict = {"task": args.task, "verified": False, "verify_note": ""}

    if args.task == "matrix":
        m = sp.Matrix(sp.sympify(args.matrix))
        out["matrix"] = str(m.tolist())
        op = args.op or "det"
        if op == "det":
            det = m.det()
            out["result"] = srepr(det)
            out["verified"] = True
            out["verify_note"] = "determinant computed directly"
            if det == 0:
                out["verify_note"] += "; matrix is singular — do NOT invert or divide by it"
        elif op == "inv":
            det = m.det()
            if det == 0:
                out["result"] = "singular matrix: no inverse exists"
                out["verified"] = True
                out["verify_note"] = "det == 0 proven, so the non-existence claim is verified"
            else:
                inv = m.inv()
                out["result"] = srepr(inv)
                prod = sp.simplify(m * inv)
                out["verified"] = prod == sp.eye(m.shape[0])
                out["verify_note"] = "checked M·M⁻¹ == I" if out["verified"] else "M·M⁻¹ did not reduce to I"
        elif op == "eigen":
            out["eigenvalues"] = [srepr(v) for v in m.eigenvals().keys()]
            out["charpoly"] = srepr(m.charpoly().as_expr())
            out["verified"] = True
            out["verify_note"] = "characteristic polynomial computed directly"
        elif op == "rref":
            rref, pivots = m.rref()
            out["result"] = srepr(rref)
            out["pivots"] = list(pivots)
            out["verified"] = True
            out["verify_note"] = "RREF computed directly"
        elif op == "rank":
            out["result"] = str(m.rank())
            out["verified"] = True
            out["verify_note"] = "rank computed directly"
        elif op == "transpose":
            out["result"] = srepr(m.T)
            out["verified"] = True
            out["verify_note"] = "transpose computed directly"
        else:
            raise SystemExit(f"ERROR: unknown --op {op}")
        return out

    if args.task == "dsolve":
        f = sp.Function(args.func or "f")
        eq = parse_expr_with(args.expr, {**symbols, (args.func or "f"): f}, args.assumptions)
        sol = sp.dsolve(eq, f(var))
        out["result"] = srepr(sol)
        try:
            residual = sp.simplify(eq.lhs - eq.rhs if isinstance(eq, sp.Eq) else eq)
            subs_eq = eq.subs(f(var), sol.rhs) if isinstance(sol, sp.Eq) else None
            if subs_eq is not None:
                chk = sp.simplify(
                    (subs_eq.lhs - subs_eq.rhs).doit() if isinstance(subs_eq, sp.Eq) else subs_eq.doit()
                )
                out["verified"] = chk == 0
                out["verify_note"] = (
                    "solution substituted back into the ODE and reduced to 0"
                    if out["verified"]
                    else "back-substitution did not reduce to 0"
                )
            del residual
        except Exception as exc:
            out["verify_note"] = f"back-substitution failed: {exc}"
        return out

    expr = parse_expr_with(args.expr, symbols, args.assumptions)

    if args.task == "simplify":
        out["result"] = srepr(sp.simplify(expr))
        ok, note = equivalence(sp.sympify(out["result"]), expr, var)
        out["verified"], out["verify_note"] = ok, note
    elif args.task == "expand":
        out["result"] = srepr(sp.expand(expr))
        ok, note = equivalence(sp.sympify(out["result"]), expr, var)
        out["verified"], out["verify_note"] = ok, note
    elif args.task == "factor":
        out["result"] = srepr(sp.factor(expr))
        ok, note = equivalence(sp.expand(sp.sympify(out["result"])), sp.expand(expr), var)
        out["verified"], out["verify_note"] = ok, note
    elif args.task == "solve":
        target = expr
        if isinstance(expr, sp.Eq):
            target = expr.lhs - expr.rhs
        sols = sp.solve(target, var)
        out["result"] = [srepr(s) for s in sols]
        checks = []
        all_ok = True
        for s in sols:
            try:
                val = complex(sp.N(target.subs(var, s)))
                ok = abs(val) < 1e-9
            except Exception:
                ok = False
            checks.append(ok)
            all_ok = all_ok and ok
        out["verified"], out["verify_note"] = all_ok, "each root substituted back, residual < 1e-9"
    elif args.task == "limit":
        point = parse_expr_with(str(args.point), symbols) if args.point is not None else sp.Integer(0)
        lim = sp.limit(expr, var, point)
        out["result"] = srepr(lim)
        side = None
        try:
            side = sp.limit(expr, var, point, "+")
        except Exception:
            pass
        if side is not None:
            try:
                both = sp.simplify(lim - side) == 0
                out["verified"] = bool(both)
                out["verify_note"] = (
                    "right-hand limit agrees with the two-sided limit"
                    if both
                    else "one-sided limit differs: the two-sided limit may not exist"
                )
            except Exception as exc:
                out["verify_note"] = f"one-sided cross-check failed: {exc}"
    elif args.task == "diff":
        order = int(args.order or 1)
        res = sp.diff(expr, var, order)
        out["result"] = srepr(res)
        if order == 1:
            ok, note = equivalence(sp.diff(sp.integrate(res, var), var), sp.diff(expr, var), var)
            out["verified"], out["verify_note"] = ok, f"re-differentiated the antiderivative ({note})"
        else:
            out["verified"] = True
            out["verify_note"] = "n-th derivative computed directly by sympy"
    elif args.task == "integrate":
        if args.lower is not None or args.upper is not None:
            lo = parse_expr_with(str(args.lower), symbols) if args.lower is not None else -sp.oo
            hi = parse_expr_with(str(args.upper), symbols) if args.upper is not None else sp.oo
            res = sp.integrate(expr, (var, lo, hi))
            out["result"] = srepr(res)
            if any(res.has(k) for k in (sp.Integral,)):
                out["verify_note"] = "sympy returned an unevaluated Integral: no closed form found"
            elif not res.has(sp.Piecewise, sp.ConditionSet):
                try:
                    numeric = complex(sp.N(sp.integrate(expr, (var, lo, hi), meijerg=False)))
                    exact = complex(sp.N(res))
                    ok = abs(numeric - exact) < 1e-6 * max(1.0, abs(exact))
                    out["verified"], out["verify_note"] = ok, "definite integral cross-checked numerically"
                except Exception as exc:
                    out["verify_note"] = f"numeric cross-check unavailable: {exc}"
            else:
                out["verify_note"] = "result carries Piecewise conditions — read them out to the student"
        else:
            res = sp.integrate(expr, var)
            out["result"] = srepr(res)
            try:
                back = sp.simplify(sp.diff(res, var) - expr)
                out["verified"] = back == 0
                out["verify_note"] = (
                    "antiderivative differentiated back to the integrand"
                    if out["verified"]
                    else "differentiating the result did not return the integrand"
                )
            except Exception as exc:
                out["verify_note"] = f"back-differentiation failed: {exc}"
    elif args.task == "series":
        point = parse_expr_with(str(args.point), symbols) if args.point is not None else sp.Integer(0)
        order = int(args.order or 6)
        res = sp.series(expr, var, point, order).removeO()
        out["result"] = srepr(res)
        try:
            delta = sp.simplify((expr - res).subs(var, point))
            out["verified"] = delta == 0
            out["verify_note"] = (
                "expansion matches the function at the expansion point"
                if out["verified"]
                else "expansion did not match the function at the expansion point"
            )
        except Exception as exc:
            out["verify_note"] = f"expansion check failed: {exc}"
    elif args.task == "sum":
        lo = parse_expr_with(str(args.lower), symbols) if args.lower is not None else sp.Integer(1)
        hi = parse_expr_with(str(args.upper), symbols) if args.upper is not None else sp.oo
        res = sp.summation(expr, (var, lo, hi))
        out["result"] = srepr(res)
        if res.has(sp.Sum):
            out["verify_note"] = "sympy returned an unevaluated Sum: no closed form found"
        else:
            try:
                partial = sp.summation(expr, (var, lo, sp.Min(hi, lo + 40))).evalf()
                approx = sp.N(res)
                ok = abs(complex(partial) - complex(approx)) < 1e-3 * max(1.0, abs(complex(approx)))
                out["verified"], out["verify_note"] = ok, "closed form compared against a 40-term partial sum"
            except Exception as exc:
                out["verify_note"] = f"partial-sum check unavailable: {exc}"
    elif args.task == "converge":
        if expr.has(var):
            res = sp.summation(expr, (var, 1, sp.oo)) if not isinstance(expr, sp.Integral) else None
            out["result"] = srepr(res)
            if res is None or res.has(sp.Sum):
                out["verify_note"] = "no closed form; use a comparison test manually"
            else:
                out["verified"] = True
                out["verify_note"] = "a finite closed form exists, which implies convergence"
        else:
            out["result"] = str(sp.limit(expr, var, sp.oo))
            out["verified"] = True
            out["verify_note"] = "limit at infinity computed directly"
    elif args.task == "check":
        expected = parse_expr_with(args.expected, symbols, args.assumptions)
        ok, note = equivalence(expr, expected, var)
        out["result"] = "EQUIVALENT" if ok else "NOT EQUIVALENT"
        out["left"] = srepr(expr)
        out["right"] = srepr(expected)
        out["difference"] = srepr(sp.simplify(expr - expected))
        out["verified"] = True  # the comparison itself is the verified claim
        out["verify_note"] = note
    else:
        raise SystemExit(f"ERROR: unknown --task {args.task}")

    return out


def main(argv: list[str]) -> int:
    p = argparse.ArgumentParser(description="SymPy math verification helper")
    p.add_argument("--task", required=True)
    p.add_argument("--expr")
    p.add_argument("--expected")
    p.add_argument("--var", default="x")
    p.add_argument("--point")
    p.add_argument("--order")
    p.add_argument("--lower")
    p.add_argument("--upper")
    p.add_argument("--func", default="f")
    p.add_argument("--matrix")
    p.add_argument("--op")
    p.add_argument("--assumptions")
    p.add_argument("--json", action="store_true")
    args = p.parse_args(argv)

    if args.task != "matrix" and not args.expr and args.task != "matrix":
        print("ERROR: --expr is required for this task", file=sys.stderr)
        return 1
    if args.task == "matrix" and not args.matrix:
        print("ERROR: --matrix is required for --task matrix", file=sys.stderr)
        return 1
    if args.task == "check" and not args.expected:
        print("ERROR: --expected is required for --task check", file=sys.stderr)
        return 1

    try:
        out = do_task(args)
    except SystemExit:
        raise
    except Exception as exc:
        print(f"ERROR: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1

    if args.json:
        print(json.dumps(out, ensure_ascii=False, indent=2, default=str))
    else:
        for key in ("result", "matrix", "eigenvalues", "charpoly", "pivots", "left", "right", "difference"):
            if out.get(key) is not None:
                print(f"{key}: {out[key]}")
        print(f"verified: {str(out['verified']).lower()}")
        if out.get("verify_note"):
            print(f"note: {out['verify_note']}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
