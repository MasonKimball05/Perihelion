import { describe, expect, it } from "vitest";
import { homebaseBase, isRemote, parseRemote, remotePath, sshCommand } from "./remote";
import { basename, joinPath, relativePath } from "./api";

describe("remote paths", () => {
  it("names a project and a path in it", () => {
    expect(parseRemote("homebase://perihelion")).toEqual({ project: "perihelion", rel: "" });
    expect(parseRemote("homebase://perihelion/")).toEqual({ project: "perihelion", rel: "" });
    expect(parseRemote("homebase://perihelion/src/a.ts")).toEqual({ project: "perihelion", rel: "src/a.ts" });
    expect(remotePath("perihelion", "src/a.ts")).toBe("homebase://perihelion/src/a.ts");
    expect(remotePath("perihelion")).toBe("homebase://perihelion");
    expect(isRemote("homebase://perihelion")).toBe(true);
    expect(isRemote("/Users/me/perihelion")).toBe(false);
    expect(isRemote(null)).toBe(false);
  });

  it("works with the path helpers the explorer and tabs use", () => {
    const root = "homebase://perihelion";
    const file = joinPath(root, "src/a.ts");
    expect(file).toBe("homebase://perihelion/src/a.ts");
    expect(basename(file)).toBe("a.ts");
    expect(basename(root)).toBe("perihelion");
    expect(relativePath(root, file)).toBe("src/a.ts");
  });
});

describe("homebaseBase", () => {
  it("uses remote.homebase when it's set", () => {
    expect(homebaseBase({ homebase: "http://pc:9000/" }, "http://localhost:11434")).toBe("http://pc:9000");
  });
  it("otherwise follows a Local AI host that goes through Homebase", () => {
    expect(homebaseBase(undefined, "http://my-pc:8090/ollama")).toBe("http://my-pc:8090");
    expect(homebaseBase({ homebase: " " }, "http://my-pc:8090/ollama/")).toBe("http://my-pc:8090");
  });
  it("is empty when there's nothing to go on", () => {
    expect(homebaseBase(undefined, "http://localhost:11434")).toBe("");
  });
});

describe("sshCommand", () => {
  it("cd's on Windows through cmd.exe, then PowerShell", () => {
    expect(sshCommand("Admin@my-pc", "C:\\Users\\Admin\\code\\perihelion")).toBe(`ssh -t Admin@my-pc 'cd /d "C:\\Users\\Admin\\code\\perihelion" && powershell -NoLogo'`);
  });
  it("uses a login shell elsewhere", () => {
    expect(sshCommand("me@box", "/home/me/perihelion")).toBe(`ssh -t me@box 'cd "/home/me/perihelion" && exec $SHELL -l'`);
  });
  it("refuses what would break out of the quoting", () => {
    expect(() => sshCommand("me@box; rm -rf ~", "/x")).toThrow();
    expect(() => sshCommand("-oProxyCommandx", "/x")).toThrow();
    expect(() => sshCommand("me@box", "/x'; rm -rf ~; '")).toThrow();
    expect(() => sshCommand("me@box", '/x" && calc && "')).toThrow();
  });
});
