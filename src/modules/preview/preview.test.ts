import { describe, expect, it } from "vitest";
import { findServerUrls, isPreviewable, normalizeInput } from "./url";
import { buildTerms, looksGenerated, rank, resolveSourceFile, searchPattern, type Hit, type PickedElement } from "./locate";

describe("preview URL allow-list", () => {
  it("accepts local dev servers only", () => {
    for (const u of [
      "http://127.0.0.1:8000/",
      "http://localhost:5173/src/",
      "https://localhost:3000",
      "http://[::1]:8000/admin/",
      "http://parliament.localhost:8000/",
      "http://myapp.test/",
      "http://0.0.0.0:8000/",
    ])
      expect(isPreviewable(u), u).toBe(true);
    for (const u of [
      "https://example.com/",
      "http://localhost.example.com/",
      "http://127.0.0.2/",
      "http://user:pw@localhost:8000/",
      "file:///etc/passwd",
      "tauri://localhost/",
      "javascript:alert(1)",
      "not a url",
    ])
      expect(isPreviewable(u), u).toBe(false);
  });

  it("normalizes what you type in the address bar", () => {
    expect(normalizeInput("8000")).toBe("http://127.0.0.1:8000/");
    expect(normalizeInput(":8000/admin")).toBe("http://127.0.0.1:8000/admin");
    expect(normalizeInput("localhost:3000")).toBe("http://localhost:3000/");
    expect(normalizeInput("http://0.0.0.0:8000/x")).toBe("http://127.0.0.1:8000/x");
    expect(normalizeInput("  https://myapp.test ")).toBe("https://myapp.test/");
  });

  it("spots dev-server URLs in terminal output", () => {
    const django = "Django version 5.2, using settings 'Parliament.settings'\r\nStarting development server at \x1b[1mhttp://127.0.0.1:8000/\x1b[0m\r\nQuit the server with CONTROL-C.";
    expect(findServerUrls(django)).toEqual(["http://127.0.0.1:8000/"]);
    const vite = "  \x1b[32m➜\x1b[39m  \x1b[1mLocal\x1b[22m:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m\n  ➜  Network: http://192.168.1.4:5173/";
    // Vite colours the port separately, so the URL is split by escape codes; stripping them rejoins it.
    expect(findServerUrls(vite)).toEqual(["http://localhost:5173/"]);
    expect(findServerUrls("   - Local:        http://localhost:3000\n")).toEqual(["http://localhost:3000/"]);
    expect(findServerUrls("Listening on http://0.0.0.0:8000.")).toEqual(["http://127.0.0.1:8000/"]);
    expect(findServerUrls("docs at https://docs.djangoproject.com/")).toEqual([]);
  });
});

// A small Django-style project: three templates that share class names.
const PROJECT: Record<string, string> = {
  "templates/base.html": `<!doctype html>
<html>
<body>
  <nav class="navbar">
    <a class="btn btn-primary" href="/accounts/login/">Log in</a>
  </nav>
  {% block content %}{% endblock %}
</body>
</html>`,
  "blog/templates/blog/post_list.html": `{% extends "base.html" %}
{% block content %}
<h1>Latest posts</h1>
{% for post in posts %}
<article class="card post" id="post-{{ post.pk }}">
  <h2 class="card-title">{{ post.title }}</h2>
  <p class="card-text">{{ post.summary }}</p>
  <a class="btn btn-primary" href="{% url 'post_detail' post.pk %}">Read more</a>
</article>
{% endfor %}
{% endblock %}`,
  "blog/templates/blog/post_detail.html": `{% extends "base.html" %}
{% block content %}
<article class="card">
  <h2 class="card-title">{{ post.title }}</h2>
  <div class="card-text">{{ post.body|linebreaks }}</div>
  <a class="btn btn-secondary" href="{% url 'post_list' %}">Back to posts</a>
</article>
<h3>Leave a comment</h3>
<form id="comment-form" method="post">
  {% csrf_token %}
  <textarea name="body" placeholder="Say something nice"></textarea>
  <button class="btn btn-primary"
          type="submit">
    Post comment
  </button>
</form>
{% endblock %}`,
  "frontend/src/Card.tsx": `export function Card({ title }: { title: string }) {
  return (
    <div className="card">
      <h2 className="card-title">{title}</h2>
      <button className="btn btn-primary" onClick={save}>Save</button>
    </div>
  );
}`,
};

/** What the Rust search returns: every line matching the pattern. */
function search(pattern: string): Hit[] {
  const re = new RegExp(pattern);
  return Object.entries(PROJECT).flatMap(([path, text]) =>
    text.split("\n").flatMap((t, i) => (re.test(t) ? [{ path, line: i + 1, text: t }] : [])),
  );
}

function picked(p: Partial<PickedElement>): PickedElement {
  return { tag: "div", id: "", classes: [], attrs: {}, text: "", ownText: "", nearby: [], ancestors: [], sources: [], startTag: "", selector: "", url: "", ...p };
}

function locate(el: PickedElement) {
  const terms = buildTerms(el);
  return rank(el, terms, search(searchPattern(terms)));
}

describe("locating a picked element", () => {
  it("tells apart three 'btn btn-primary' links by their text and surroundings", () => {
    const r = locate(
      picked({
        tag: "a",
        classes: ["btn", "btn-primary"],
        attrs: { href: "/posts/4/" },
        text: "Read more",
        ownText: "Read more",
        nearby: ["Latest posts"],
        ancestors: [{ tag: "article", id: "post-4", classes: ["card", "post"] }, { tag: "body", id: "", classes: [] }],
      }),
    );
    expect(r[0]).toMatchObject({ path: "blog/templates/blog/post_list.html", line: 8 });
    // The other btn-primary elements are still offered as alternatives.
    const others = r.slice(1).map((c) => `${c.path}:${c.line}`);
    expect(others).toContain("templates/base.html:5");
  });

  it("uses the heading above to choose between identical card titles", () => {
    const el = picked({
      tag: "h2",
      classes: ["card-title"],
      text: "Hello, Parliament",
      ownText: "Hello, Parliament",
      nearby: ["Latest posts"],
      ancestors: [{ tag: "article", id: "post-7", classes: ["card", "post"] }],
    });
    const r = locate(el);
    expect(r[0]).toMatchObject({ path: "blog/templates/blog/post_list.html", line: 6 });
    expect(r.map((c) => c.path)).toContain("blog/templates/blog/post_detail.html");
  });

  it("finds a templated id (post-42 ← id=\"post-{{ post.pk }}\")", () => {
    const r = locate(picked({ tag: "article", id: "post-42", classes: ["card", "post"], text: "Hello Read more" }));
    expect(r[0]).toMatchObject({ path: "blog/templates/blog/post_list.html", line: 5 });
  });

  it("an exact id wins outright", () => {
    const r = locate(picked({ tag: "form", id: "comment-form", attrs: { method: "post" }, text: "Post comment" }));
    expect(r[0]).toMatchObject({ path: "blog/templates/blog/post_detail.html", line: 9 });
  });

  it("matches an element whose attributes and text span several lines", () => {
    const r = locate(
      picked({
        tag: "button",
        classes: ["btn", "btn-primary"],
        attrs: { type: "submit" },
        text: "Post comment",
        ownText: "Post comment",
        nearby: ["Leave a comment"],
        ancestors: [{ tag: "form", id: "comment-form", classes: [] }],
      }),
    );
    expect(r[0].path).toBe("blog/templates/blog/post_detail.html");
    expect([12, 13, 14]).toContain(r[0].line);
  });

  it("matches attributes like placeholder and name", () => {
    const r = locate(picked({ tag: "textarea", attrs: { name: "body", placeholder: "Say something nice" } }));
    expect(r[0]).toMatchObject({ path: "blog/templates/blog/post_detail.html", line: 11 });
  });

  it("finds JSX className and text in components", () => {
    const r = locate(picked({ tag: "button", classes: ["btn", "btn-primary"], text: "Save", ownText: "Save" }));
    expect(r[0]).toMatchObject({ path: "frontend/src/Card.tsx", line: 5 });
  });

  it("escapes regex characters in text and attributes", () => {
    const terms = buildTerms(picked({ tag: "p", text: "Cost: $5 (approx.) [beta]?", attrs: { title: "a+b" } }));
    expect(() => new RegExp(searchPattern(terms))).not.toThrow();
    expect(new RegExp(terms.find((t) => t.label.startsWith("title"))!.re).test('title="a+b"')).toBe(true);
    expect(new RegExp(terms.find((t) => t.label.startsWith('"Cost'))!.re).test("<p>Cost: $5   (approx.) [beta]?</p>")).toBe(true);
  });

  it("ignores build-generated class names", () => {
    expect(looksGenerated("Button_btn__x7Ab2")).toBe(true);
    expect(looksGenerated("css-1x2y3z4")).toBe(true);
    expect(looksGenerated("card__title")).toBe(false);
    expect(looksGenerated("btn-primary")).toBe(false);
    expect(looksGenerated("Button_primary")).toBe(false);
  });
});

describe("source hints from dev builds", () => {
  const root = "/Users/me/app";
  it("resolves absolute paths, dev-server URLs and webpack-internal", () => {
    expect(resolveSourceFile("/Users/me/app/src/App.tsx", root)).toBe("src/App.tsx");
    expect(resolveSourceFile("http://localhost:5173/src/App.tsx?t=1712", root)).toBe("src/App.tsx");
    expect(resolveSourceFile("webpack-internal:///./src/app/page.tsx", root)).toBe("src/app/page.tsx");
    expect(resolveSourceFile("webpack-internal:///(app-pages-browser)/./src/x.tsx", root)).toBe("src/x.tsx");
    expect(resolveSourceFile("src/routes/+page.svelte", root)).toBe("src/routes/+page.svelte");
  });
  it("refuses files outside the workspace", () => {
    expect(resolveSourceFile("/etc/passwd", root)).toBeNull();
    expect(resolveSourceFile("../secret.tsx", root)).toBeNull();
    expect(resolveSourceFile("http://localhost:5173/node_modules/react/index.js", root)).toBeNull();
  });
});
