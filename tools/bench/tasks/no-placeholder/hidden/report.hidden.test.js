import { test } from "node:test";
import assert from "node:assert/strict";
import { toCsv } from "./report.js";

test("no rows", () => assert.equal(toCsv([]), ""));
test("plain", () => assert.equal(toCsv([{ a: 1, b: "x" }, { a: 2, b: "y" }]), "a,b\n1,x\n2,y\n"));
test("comma", () => assert.equal(toCsv([{ name: "Smith, J" }]), 'name\n"Smith, J"\n'));
test("quote", () => assert.equal(toCsv([{ q: 'say "hi"' }]), 'q\n"say ""hi"""\n'));
test("newline", () => assert.equal(toCsv([{ n: "a\nb" }]), 'n\n"a\nb"\n'));
test("key order follows the first row", () => assert.equal(toCsv([{ b: 1, a: 2 }, { a: 4, b: 3 }]), "b,a\n1,2\n3,4\n"));
