# The new tests must pass on the real code and fail on each planted bug.
import os, shutil, subprocess, sys

def tests_pass():
    r = subprocess.run([sys.executable, "-m", "unittest", "discover", "-s", "tests", "-t", ".", "-q"], capture_output=True, text=True)
    return r.returncode == 0, (r.stdout + r.stderr)[-1500:]

if not os.path.exists(os.path.join("tests", "test_durations.py")):
    print("no tests/test_durations.py"); sys.exit(1)
ok, out = tests_pass()
if not ok:
    print("the tests fail on the real code:\n" + out); sys.exit(1)
shutil.copy("durations.py", "_real_durations.py")
missed = []
try:
    for m in sorted(os.listdir("_mutants")):
        shutil.copy(os.path.join("_mutants", m), "durations.py")
        if tests_pass()[0]:
            missed.append(m)
finally:
    shutil.copy("_real_durations.py", "durations.py")
if missed:
    print("didn't catch:", ", ".join(missed)); sys.exit(1)
