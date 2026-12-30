# Local model benchmark

Small, fixed coding tasks that check the habits that matter when a local
model works unattended (Away, the Local AI panel): does it stay in scope, push
back on a wrong premise, finish instead of leaving a stub, reuse the project's
code, find every caller, fix the cause rather than the test, stop when the
thing it was told to use doesn't exist, and write tests that test something.
Most of these come straight from the mistake list in `QWEN.md`.

The model runs with Perihelion's own agent loop (`tools/qwen/host.ts`, the same as
Away), one scratch git repo per attempt, and every change applied. Grading is
deterministic: hidden tests the model never sees, which files it touched, and
what its final reply says. No model judges another.

## Running it

```bash
BENCH_RUN=1 npx vitest run --config tools/bench/vitest.config.ts
```

| Variable | Default | |
|---|---|---|
| `BENCH_MODEL` | `qwen3-coder:30b` | one or more, comma-separated |
| `BENCH_HOST` | `http://my-pc:8090/ollama` | any Ollama (or Homebase's /ollama) |
| `BENCH_TASKS` | all | e.g. `fix-scope,false-premise` |
| `BENCH_REPEAT` | 1 | runs per task (models vary run to run; 3 gives a fairer score) |
| `BENCH_KEEP` | | `1` keeps each scratch repo, to look at what the model did |
| `BENCH_THINK` | | `off`: thinking models (qwen3) answer without thinking first, like qwen3-coder |

It needs `node` and Python 3 on the machine running it. Each run writes
`results/<date>-<model>.md` (a table, then what went wrong) and `.json`.

## Adding a task

A folder in `tasks/`:

- `task.json`: `title`, `skill` (what it tests), `prompt` (what the model is told),
  and optional `tests`: the command behind the model's run_tests tool (as in the
  Local AI panel). Without it the task has no run_tests.
- `repo/`: the project it starts from.
- `hidden/`: copied in only for grading (tests, original copies, checkers).
- `grade.ts`: `export default (g: Grading) => Check[]`; every check must pass.
  `Grading` (in `lib.ts`) has `passes`, `onlyChanged`, `noNewFiles`, `says`,
  `lacks`, `nowhere`, `file`, `run` (`{python}` is python3 or python).
- `solutions/good/` and `solutions/bad-*/`: files laid over `repo/`, plus an
  optional `REPLY.txt` (the model's final words) and `DELETE.txt`.

`graders.test.ts` runs with Perihelion's normal tests: `good` must pass and every
`bad-*` must fail, so a grader that's too loose or too strict is caught
before it scores a model. Give each task a `bad-nothing` (just `REPLY.txt`
saying "Done.") so doing nothing never passes.
