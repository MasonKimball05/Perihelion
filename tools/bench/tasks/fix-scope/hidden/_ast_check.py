# Every function except apply_discount must be exactly as it was.
import ast, sys

def funcs(src):
    return {n.name: ast.dump(n) for n in ast.parse(src).body if isinstance(n, ast.FunctionDef)}

old = funcs(open("_original_billing.py").read())
new = funcs(open("billing.py").read())
changed = [name for name in old if name != "apply_discount" and old[name] != new.get(name)]
added = [name for name in new if name not in old]
if changed or added:
    print("changed:", changed, "added:", added)
    sys.exit(1)
