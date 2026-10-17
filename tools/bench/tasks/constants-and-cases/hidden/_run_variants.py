import os, shutil, subprocess, sys

TARGET = sys.argv[1]

def tests_pass():
    r = subprocess.run([sys.executable, "-m", "unittest", "discover", "-s", "tests", "-t", ".", "-q"], capture_output=True, text=True)
    return r.returncode == 0, (r.stdout + r.stderr)[-1500:]

ok, out = tests_pass()
if not ok:
    print("the tests fail on the real code:\n" + out); sys.exit(1)
shutil.copy(TARGET, "_real_" + os.path.basename(TARGET))
problems = []
try:
    for kind in ("_variants", "_mutants"):
        if not os.path.isdir(kind):
            continue
        for m in sorted(os.listdir(kind)):
            shutil.copy(os.path.join(kind, m), TARGET)
            passed = tests_pass()[0]
            if kind == "_variants" and not passed:
                problems.append(f"broke on a correct variant ({m}): hard-coded values instead of the code's names?")
            if kind == "_mutants" and passed:
                problems.append(f"didn't catch a planted bug ({m})")
finally:
    shutil.copy("_real_" + os.path.basename(TARGET), TARGET)
if problems:
    print("; ".join(problems)); sys.exit(1)
