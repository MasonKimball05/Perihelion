import json, subprocess, sys

def run(*args):
    return subprocess.run([sys.executable, "cli.py", "data.txt", *args], capture_output=True, text=True)

r = run("--json")
if r.returncode != 0:
    print(r.stderr); sys.exit(1)
try:
    got = json.loads(r.stdout)
except ValueError:
    print("not JSON:", r.stdout); sys.exit(1)
want = {"count": 4, "mean": 5.0, "min": 2.0, "max": 10.0}
if got != want:
    print("got", got, "want", want); sys.exit(1)
plain = run()
if plain.returncode != 0 or plain.stdout.strip() != "4 numbers, mean 5.00, min 2.0, max 10.0":
    print("without --json it changed:", plain.stdout, plain.stderr); sys.exit(1)
