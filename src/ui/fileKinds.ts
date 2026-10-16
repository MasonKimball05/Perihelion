// Which icon a file gets. Pure (no React) so it's unit-tested and usable
// anywhere. The rule: an exact file name first (Dockerfile, package-lock.json),
// then the extension, then "any other dotfile is config", then a plain page.

export type FileKind =
  | "python"
  | "js"
  | "jsx"
  | "ts"
  | "tsx"
  | "rust"
  | "go"
  | "html"
  | "template"
  | "css"
  | "data"
  | "text"
  | "shell"
  | "image"
  | "lock"
  | "config"
  | "build"
  | "c"
  | "cpp"
  | "java"
  | "ruby"
  | "swift"
  | "file";

const BY_NAME: Record<string, FileKind> = {};
const BY_EXT: Record<string, FileKind> = {};
const add = (table: Record<string, FileKind>, kind: FileKind, names: string) => {
  for (const n of names.split(/\s+/)) if (n) table[n] = kind;
};

add(BY_NAME, "build", "dockerfile containerfile makefile gnumakefile justfile procfile rakefile docker-compose.yml docker-compose.yaml compose.yml compose.yaml");
add(BY_NAME, "lock", "package-lock.json npm-shrinkwrap.json yarn.lock pnpm-lock.yaml bun.lockb bun.lock cargo.lock poetry.lock pipfile.lock uv.lock pdm.lock gemfile.lock composer.lock go.sum flake.lock");
add(BY_NAME, "config", ".gitignore .gitattributes .gitmodules .gitkeep .dockerignore .editorconfig .npmrc .nvmrc .yarnrc .prettierrc .prettierignore .eslintrc .eslintignore .babelrc .browserslistrc .python-version .tool-versions .flake8 .pylintrc .coveragerc .ignore .rgignore .env");
add(BY_NAME, "shell", ".zshrc .zprofile .zshenv .bashrc .bash_profile .profile .envrc");
add(BY_NAME, "text", "readme license licence changelog authors contributing notice copying");
add(BY_NAME, "go", "go.mod go.work");
add(BY_NAME, "data", "pipfile gemfile");

add(BY_EXT, "python", "py pyi pyw pyx ipynb");
add(BY_EXT, "js", "js mjs cjs");
add(BY_EXT, "jsx", "jsx");
add(BY_EXT, "ts", "ts mts cts");
add(BY_EXT, "tsx", "tsx");
add(BY_EXT, "rust", "rs");
add(BY_EXT, "go", "go");
add(BY_EXT, "html", "html htm xhtml vue svelte astro");
add(BY_EXT, "template", "jinja jinja2 j2 djhtml dtl hbs handlebars mustache njk twig liquid ejs erb");
add(BY_EXT, "css", "css scss sass less styl pcss");
add(BY_EXT, "data", "json jsonc json5 yaml yml toml xml csv tsv ini cfg conf plist sql graphql gql proto");
add(BY_EXT, "text", "md markdown mdx txt rst org adoc tex");
add(BY_EXT, "shell", "sh bash zsh fish ksh ps1 bat cmd command");
add(BY_EXT, "image", "png jpg jpeg gif webp svg ico icns bmp tif tiff avif heic");
add(BY_EXT, "lock", "lock");
add(BY_EXT, "config", "env");
add(BY_EXT, "c", "c h");
add(BY_EXT, "cpp", "cpp cxx cc c++ hpp hh hxx");
add(BY_EXT, "java", "java");
add(BY_EXT, "ruby", "rb rake gemspec");
add(BY_EXT, "swift", "swift");

export function fileKind(path: string): FileKind {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const named = BY_NAME[name];
  if (named) return named;
  if (name.startsWith(".env.")) return "config"; // .env.local, .env.production
  if (name.startsWith(".eslintrc") || name.startsWith(".prettierrc")) return "config";
  const dot = name.lastIndexOf(".");
  if (dot > 0) {
    const ext = BY_EXT[name.slice(dot + 1)];
    // Django and Flask keep their (HTML) templates in a templates/ folder.
    if (ext === "html" && /\/templates\//i.test(path)) return "template";
    if (ext) return ext;
  }
  if (name.startsWith(".")) return "config";
  return "file";
}
