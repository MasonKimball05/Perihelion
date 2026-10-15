import { describe, expect, it } from "vitest";
import { snippet } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { appliesTo, parseSnippetFile, snippetVars, toTemplate } from "./snippets";

const vars = snippetVars({ path: "/ws/app/views.py", root: "/ws", selection: "x", line: "", now: new Date(2026, 9, 14, 9, 5, 7) });

describe("snippet files", () => {
  it("reads prefixes, bodies, scopes and comments", () => {
    const list = parseSnippetFile(
      `{
        // a comment
        "Main": { "prefix": ["main", "ifmain"], "body": ["if __name__ == \\"__main__\\":", "\\t$0"], "description": "Main guard" },
        "Todo": { "prefix": "todo", "body": "# TODO: $1", "scope": "python, django-html" },
        "Broken": { "body": "no prefix" }
      }`,
      { source: "mine.code-snippets" },
    );
    expect(list.map((s) => s.prefix)).toEqual(["main", "ifmain", "todo"]);
    expect(list[0].body).toBe('if __name__ == "__main__":\n\t$0');
    expect(list[0].languages).toBeNull();
    expect(list[2].languages).toEqual(["python", "html"]);
    expect(appliesTo(list[2], "html") && !appliesTo(list[2], "go") && appliesTo(list[0], "go")).toBe(true);
    expect(parseSnippetFile(`{ "A": { "prefix": "a", "body": "a" } }`, { language: "python", source: "python.json" })[0].languages).toEqual(["python"]);
    expect(() => parseSnippetFile("[]", { source: "x" })).toThrow();
  });
});

describe("snippet bodies", () => {
  it("keeps tab stops, defaults and the final cursor", () => {
    expect(toTemplate("def ${1:name}(${2}):\n\t$0", vars)).toBe("def ${1:name}(${2}):\n\t${0}");
    expect(toTemplate("for $1 in $2: $1", vars)).toBe("for ${1} in ${2}: ${1}");
  });
  it("resolves choices, variables and escapes", () => {
    expect(toTemplate("${1|GET,POST|}", vars)).toBe("${1:GET}");
    expect(toTemplate("# $TM_FILENAME_BASE (${CURRENT_YEAR}-$CURRENT_MONTH)", vars)).toBe("# views (2026-10)");
    expect(toTemplate("${UNKNOWN_VAR}", vars)).toBe("${UNKNOWN_VAR}");
    expect(toTemplate("${MISSING:fallback}", vars)).toBe("fallback");
    expect(toTemplate("cost: \\$5 \\}", vars)).toBe("cost: $5 \\}");
    expect(toTemplate("{% block ${1:content} %}{% endblock %}", vars)).toBe("\\{% block ${1:content} %\\}\\{% endblock %\\}");
    expect(toTemplate("${1:outer ${2:inner}}", vars)).toBe("${1:outer inner}");
    expect(toTemplate("${TM_FILENAME/(.*)\\.py/$1/}", vars)).toBe("views.py");
  });
  it("produces templates CodeMirror accepts, with braces kept literally", () => {
    const tpl = toTemplate('{% url "${1:name}" %}$0', vars);
    const state = EditorState.create({ doc: "" });
    let inserted = "";
    const view = {
      state,
      dispatch: (tr: { state: EditorState }) => void (inserted = tr.state.doc.toString()),
    } as unknown as Parameters<ReturnType<typeof snippet>>[0];
    snippet(tpl)(view, null as never, 0, 0);
    expect(inserted).toBe('{% url "name" %}');
  });
});
