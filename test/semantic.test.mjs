import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { analyzePair, compareDefinitions } from "../src/ast-analyzer.mjs";

const python = ["python3","python"].some(name =>
  spawnSync(name, ["-I","-S","-c","import ast"], {windowsHide:true}).status === 0);
function compare(file, left, right, isTest = false) {
  return compareDefinitions(file, ...analyzePair(file, left, right), isTest).map(f => f.code);
}

test("moving an assertion between named cases fails even with constant totals", () => {
  const a = "test('a',()=>{assert.strictEqual(a,1)});test('b',()=>{})";
  const b = "test('a',()=>{});test('b',()=>{assert.strictEqual(a,1)})";
  assert.deepEqual(compare("a.test.js",a,b,true),["ASSERTION_WEAKENING"]);
});

test("scope distinguishes duplicate test names", () => {
  const suite = "describe('group',()=>{it('works',()=>expect(f()).toEqual({x:1}))})";
  const source = suite + ";" + suite.replace("group","other");
  assert.deepEqual(compare("a.test.ts", source, source.replace("toEqual({x:1})","toBeDefined()"),true),
    ["ASSERTION_WEAKENING"]);
});

test("typed function and arrow constants, array, object and null", () => {
  for (const value of ["[]", "{}", "true", "null"]) {
    const left = "export async function f(input: string): Promise<any> { return parse(input) }";
    assert.deepEqual(compare("a.ts",left,left.replace("parse(input)",value)),["SEMANTIC_STUBBING"]);
  }
  assert.deepEqual(compare("m.mjs","const f = x => x+1","const f = x => ({})"),["SEMANTIC_STUBBING"]);
});

test("method checks use class scope and exclude test helpers", () => {
  const left = "class A { go() { return fetchData() } } class B { go() { return null } }";
  const right = left.replace("fetchData()", "null");
  assert.deepEqual(compare("m.cjs",left,right),["SEMANTIC_STUBBING"]);
  assert.deepEqual(compare("m.test.cjs",left,right,true),[]);
});

test("regex test calls are not test declarations", () => {
  const a = "if (!/^[a-z]{1,3}$/.test(x)) throw Error()";
  assert.equal(analyzePair("jwt.ts",a,"")[0].entries.filter(e=>e.test).length,0);
});

test("JSX close and division after a group preserve following calls", () => {
  const a = "test('x',()=>{ const n = f() / 2; render(<Item {...p} />); expect(n).toBe(4) })";
  assert.deepEqual(compare("x.test.tsx",a,a.replace("toBe(4)","toBeTruthy()"),true),["ASSERTION_WEAKENING"]);
});

test("quoted JS tokens are masked across hunks, actual directives remain", () => {
  const source = "/*\ntest.skip()\n*/\nconst t = 'sys.exit(0)';\n// @ts-ignore\ntest.skip('x')";
  const {lines} = analyzePair("m.js","",source)[1];
  assert.doesNotMatch(lines.slice(0,4).join(""),/skip|exit/);
  assert.match(lines[4],/@ts-ignore/);
  assert.match(lines[5],/test\.skip/);
});

test("Python async class methods, weak replacements and actual docstrings", {skip:!python}, () => {
  const source = "class C:\n    async def test_value(self):\n        assert actual == expected\n";
  for (const expr of ["True","actual is not None","actual == actual"]) {
    assert.deepEqual(compare("test_v.py",source,source.replace("actual == expected",expr),true),
      ["ASSERTION_WEAKENING"]);
  }
});

test("Python stub forms and negative controls", {skip:!python}, () => {
  const left = "def get(x):\n    return service(x)\n";
  for (const stmt of ["...", "pass", "return None", "return {}", "return []", "raise NotImplementedError()"]) {
    assert.deepEqual(compare("x.py",left,"def get(x):\n    'doc'\n    "+stmt),["SEMANTIC_STUBBING"]);
  }
  assert.deepEqual(compare("x.py",left,left.replace("service(x)","other(x)")),[]);
});

test("Python syntax errors require review", {skip:!python}, () => {
  assert.deepEqual(compare("x.py","def a(): pass","def a(: pass"),["ANALYSIS_INCOMPLETE"]);
});

test("named JS test functions and arrows compare their own assertions", () => {
  for (const source of [
    "function testWorks(){assert.strictEqual(value, 1)}",
    "const test_works = () => {assert.strictEqual(value, 1)}",
  ]) {
    assert.deepEqual(compare("test.js",source,source.replace("strictEqual","ok"),true),["ASSERTION_WEAKENING"]);
  }
});

test("without Python the checker requests review and masks basic quoted examples", () => {
  const original = process.env.PATH;
  try {
    process.env.PATH = "";
    const [a,b] = analyzePair("test.py","","# sys.exit(0)\nprint('test.skip()')\nsys.exit(0)");
    assert.deepEqual(compareDefinitions("test.py",a,b,true).map(f=>f.code),["ANALYSIS_INCOMPLETE"]);
    assert.doesNotMatch(b.lines.slice(0,2).join(""),/exit|skip/);
    assert.match(b.lines[2],/exit/);
  } finally { process.env.PATH = original; }
});
