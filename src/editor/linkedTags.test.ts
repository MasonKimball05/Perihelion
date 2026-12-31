import { history, undo } from "@codemirror/commands";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { EditorState, type Extension } from "@codemirror/state";
import { beforeAll, describe, expect, it } from "vitest";
import { linkedTags } from "./linkedTags";

/** An editor's state with the cursor at the "|", and what typing does to it. */
function at(text: string, language: Extension, more: Extension = []) {
  const cursor = text.indexOf("|");
  let state = EditorState.create({ doc: text.replace("|", ""), extensions: [language, linkedTags, history(), more] });
  state = state.update({ selection: { anchor: cursor } }).state;
  const me = {
    type(insert: string) {
      for (const ch of insert) state = state.update(state.replaceSelection(ch), { userEvent: "input.type" }).state;
      return me;
    },
    back(n = 1) {
      for (; n; n--) state = state.update({ changes: { from: state.selection.main.head - 1, to: state.selection.main.head }, userEvent: "delete.backward" }).state;
      return me;
    },
    undo() {
      undo({ state, dispatch: (tr) => (state = tr.state) });
      return me;
    },
    text: () => state.doc.toString(),
  };
  return me;
}

describe("renaming a tag", () => {
  const jsx = javascript({ jsx: true, typescript: true });
  // An editor gives parsing 20 ms at a time, and a parser's first run on a busy computer can take longer.
  beforeAll(() => {
    for (let i = 0; i < 20; i++) for (const l of [html(), jsx]) l.language.parser.parse("const a = <Foo x={1}><b>y</b></Foo>;");
  });
  it("renames its other half, from either end", () => {
    expect(at("<div|><p>x</p></div>", html()).type("s").text()).toBe("<divs><p>x</p></divs>");
    expect(at("<ul><li>x</li|></ul>", html()).back(2).type("p").text()).toBe("<ul><p>x</p></ul>");
    expect(at("const a = <Foo| x={1}><b>y</b></Foo>;", jsx).back(3).type("Bar.Baz").text()).toBe("const a = <Bar.Baz x={1}><b>y</b></Bar.Baz>;");
  });
  it("goes through an empty name, and undoes both together", () => {
    const e = at("<div|>x</div>", html()).back(3);
    expect(e.text()).toBe("<>x</>");
    expect(e.type("section").text()).toBe("<section>x</section>");
    for (let i = 0; i < 5 && e.text() !== "<div>x</div>"; i++) e.undo();
    expect(e.text()).toBe("<div>x</div>");
  });
  it("keeps to the name", () => {
    expect(at("<div|>x</div>", html()).type(" a").text()).toBe("<div a>x</div>");
    expect(at("<div>x|</div>", html()).type("y").text()).toBe("<div>xy</div>");
    expect(at("<br|>x", html()).type("s").text()).toBe("<brs>x");
    expect(at('<div cl|ass="a">x</div>', html()).type("s").text()).toBe('<div clsass="a">x</div>');
    expect(at("if (a <b| && c) {}", jsx).type("d").text()).toBe("if (a <bd && c) {}");
  });
});
