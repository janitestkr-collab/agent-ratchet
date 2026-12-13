import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const pythonScript = fileURLToPath(new URL("./py_ast_analyzer.py", import.meta.url));
const closing = new Map([["(", ")"], ["[", "]"], ["{", "}"]]);
const regexStart = new Set([undefined, "=", "=>", "(", "[", "{", ",", ":", "return", "!", ";", "||", "&&", "?"]);

// Lex once over the whole file, retaining source lines and nested delimiter nodes.
// The second view masks literal contents for the legacy line-oriented rules.
function parseGroups(source) {
  const root = [];
  const stack = [root];
  const masked = [];
  let line = 1;
  let i = 0;
  let issue;
  const word = /[\w$]+|=>|===?|!==?|\.\.\.|&&|\|\||\s+|./y;
  while (i < source.length) {
    const list = stack.at(-1);
    const start = i;
    const c = source[i++];
    const next = source[i];
    let literal = false;
    let comment = false;
    if (c === "/" && (next === "/" || next === "*")) {
      comment = true;
      const end = source.indexOf(next === "/" ? "\n" : "*/", i + 1);
      i = end < 0 ? source.length : end + (next === "/" ? 0 : 2);
    } else if (c === "'" || c === '"' || c === "`" ||
               (c === "/" && !list.at(-1)?.children && regexStart.has(list.at(-1)?.v) && source[start-1] !== "<")) {
      literal = true;
      let inClass = false;
      while (i < source.length) {
        const k = source[i++];
        if (k === "\\") { if (i < source.length) i++; continue; }
        if (k === "\n" && c !== "`") break;
        if (c === "/" && k === "[") inClass = true;
        if (c === "/" && k === "]") inClass = false;
        if (!inClass && k === c) break;
      }
    } else {
      word.lastIndex = start;
      i = start + (word.exec(source)?.[0].length ?? 1);
    }
    const raw = source.slice(start, i);
    if (comment) {
      const directive = /^..[\t ]*(eslint-disable(?:-next-line|-line)?\b|@ts-(?:ignore|expect-error)\b)/.exec(raw);
      masked.push((directive?.[1] ?? "") + raw.replace(/[^\n]/g, " "));
    } else {
      masked.push(literal ? raw.replace(/[^\n]/g, " ") : raw);
      if (!/^\s/.test(raw)) {
        if (closing.has(raw)) {
          const children = [];
          list.push({ v: raw, line, children });
          stack.push(children);
        } else if (/^[)\]}]$/.test(raw)) {
          if (stack.length > 1 && closing.get(stack.at(-2).at(-1).v) === raw) stack.pop();
          else issue = "Unbalanced JS delimiters";
        } else list.push({ v: raw, line, literal });
      }
    }
    line += raw.split("\n").length - 1;
  }
  if (stack.length > 1) issue = "Unbalanced JS delimiters";
  return { root, lines: masked.join("").split("\n"), issue };
}

function isStub(body, expression) {
  let nodes = body.filter(t => t.v !== ";");
  if (!nodes.length) return true;
  if (!expression) {
    if (nodes[0].v === "throw") {
      return nodes[1]?.v === "new" && nodes[2]?.v === "Error" &&
        /not implemented|todo|stub/i.test(nodes[3]?.children?.[0]?.v ?? "");
    }
    if (nodes[0].v !== "return") return false;
    nodes = nodes.slice(1);
    if (!nodes.length) return true;
  }
  while (nodes.length === 1 && nodes[0].v === "(") nodes = nodes[0].children;
  if (nodes[1]?.v === "as") nodes = nodes.slice(0, 1);
  if (nodes.length !== 1) return false;
  const node = nodes[0];
  return (node.literal && !node.v.includes("$"+"{")) ||
    /^(?:true|false|null|undefined|\d+)$/.test(node.v) ||
    ((node.v === "[" || node.v === "{") && !node.children.length);
}

const weak = new Set(["ok", "assert", "toBeTruthy", "toBeFalsy", "toBeDefined", "toBeUndefined"]);
const strong = new Set(["strictEqual", "deepStrictEqual", "equal", "deepEqual", "toBe", "toEqual", "toStrictEqual"]);
function assertions(nodes, counts = { total: 0, strong: 0, weak: 0 }) {
  for (const [i, node] of nodes.entries()) {
    if (node.children) assertions(node.children, counts);
    if (node.v !== "(") continue;
    const method = nodes[i-1]?.v;
    const receiver = nodes[i-3]?.v;
    const direct = method === "assert" || (nodes[i-2]?.v === "." && receiver === "assert");
    let j = i-2;
    while (nodes[j]?.v === "." && ["not","resolves","rejects"].includes(nodes[j-1]?.v)) j -= 2;
    const matcher = nodes[j]?.v === "." && nodes[j-1]?.v === "(" && nodes[j-2]?.v === "expect";
    if (!direct && !matcher && !strong.has(method)) continue;
    counts.total++;
    const args = node.children;
    const actual = matcher ? nodes[j-1].children : args.slice(0,1);
    const expected = matcher ? args[0] : args[1]?.v === "," ? args[2] : null;
    const same = actual.length === 1 && !actual[0].children && actual[0].v === expected?.v &&
      (matcher ? args.length === 1 : args.length === 3);
    if (weak.has(method) || (strong.has(method) && same)) counts.weak++;
    else if (strong.has(method)) counts.strong++;
  }
  return counts;
}

function functionEntry(name, line, body, expression) {
  if (/(?:^|\.)test(?:[A-Z_$]|$)/.test(name)) {
    return { name, line, test:true, ...assertions(body) };
  }
  return { name, line, test:false, stub:isStub(body,expression) };
}

function definitions(nodes, scope = [], entries = []) {
  const at = i => nodes[i]?.v;
  for (const [i, node] of nodes.entries()) {
    const parent = at(i-1);
    const testReceiver = at(i-2) !== "." || ["Deno","t","QUnit"].includes(at(i-3));
    if (node.v === "(" && testReceiver && ["test","it","describe","suite","context"].includes(parent)) {
      const args = node.children;
      const label = args[0]?.v.replace(/^['"`]|['"`]$/g, "") ?? "";
      if (["test","it"].includes(parent)) {
        entries.push({ name: [...scope, label].join("/"), line: node.line, test: true,
          ...assertions(args) });
      } else definitions(args, [...scope, label], entries);
      continue;
    }
    // Declarations, methods and typed signatures, including generic parameters.
    if (node.v === "(") {
      let nameIndex = i-1;
      if (parent === ">") {
        let depth = 1;
        while (depth && nameIndex > 0) {
          const token = at(--nameIndex);
          if (token === "<") depth--;
          if (token === ">") depth++;
        }
        nameIndex--;
      }
      let name = at(nameIndex);
      let b = i+1;
      if (at(b) === ":") {
        b++;
        while (b < nodes.length && !["{",";","=","=>"].includes(at(b))) b++;
        if (at(b) === "{" && at(b+1) === "{") b++;
      }
      if (name === "function" && at(nameIndex-1) === "=") name = at(nameIndex-2);
      else if (name === "function" && at(nameIndex-1) === "default") name = "default";
      if (name && /^[\w$]+$/.test(name) && !/^(if|while|switch|catch|for|with|function)$/.test(name) && at(b) === "{") {
        const body = nodes[b].children;
        entries.push(functionEntry([...scope,name].join("."), node.line, body, false));
      }
    }
    if (node.v === "=>") {
      let eq = i-1;
      while (eq >= 0 && !["=", ";", ",", "=>","{"].includes(at(eq))) eq--;
      if (at(eq) === "=" && nodes[eq-1]) {
        let end = i+1;
        while (end < nodes.length && ![";",","].includes(at(end)) &&
          !(end > i+1 && nodes[end].line > nodes[end-1].line && /^(export|const|let|function|class)$/.test(at(end)))) end++;
        const block = at(i+1) === "{";
        const body = block ? nodes[i+1].children : nodes.slice(i+1,end);
        entries.push(functionEntry([...scope,at(eq-1)].join("."), node.line, body, !block));
      }
    }
    if (node.children) {
      const childScope = node.v === "{" && at(i-2) === "class" ? [...scope,parent] : scope;
      definitions(node.children, childScope, entries);
    }
  }
  return entries;
}

// Keep the basic line checks usable without an interpreter. This fallback
// cannot compare Python definitions and always requests manual review.
function fallbackPython(src) {
  const masked = src.replace(/'''[\s\S]*?(?:'''|$)|"""[\s\S]*?(?:"""|$)|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|#[^\n]*/g,
    raw => /^#\s*(?:noqa|type:\s*ignore)/.test(raw) ? raw : raw.replace(/[^\n]/g," "));
  return { lines:masked.split("\n"), entries:[], issue:"Python AST unavailable" };
}

export function analyzePair(file, before, after) {
  if (/\.py$/i.test(file)) {
    for (const cmd of process.platform === "win32" ? ["python","python3"] : ["python3","python"]) {
      const p = spawnSync(cmd, ["-I", "-S", "-B", pythonScript], {
        input: JSON.stringify([before,after]), encoding: "utf8", windowsHide:true,
        timeout: 10000, maxBuffer: 32 << 20,
      });
      if (p.status === 0) return JSON.parse(p.stdout);
    }
    return [before,after].map(fallbackPython);
  }
  return [before,after].map(source => {
    const { root, lines, issue } = parseGroups(source);
    return { lines, entries: definitions(root), issue };
  });
}

export function compareDefinitions(file, before, after, testFile) {
  const findings = [];
  const old = new Map();
  for (const entry of before.entries) {
    const key = entry.test + ":" + entry.name;
    if (!old.has(key)) old.set(key, []);
    old.get(key).push(entry);
  }
  for (const entry of after.entries) {
    const prior = old.get(entry.test + ":" + entry.name)?.shift();
    if (!prior) continue;
    const { name, line } = entry;
    if (entry.test && (entry.total < prior.total ||
        (entry.strong < prior.strong && entry.weak > prior.weak))) {
      findings.push({ severity:"FAIL", code:"ASSERTION_WEAKENING", file, line,
        message:"Assertion strength or count dropped in " + name,
        detail:"total " + prior.total + " -> " + entry.total + ", strong " + prior.strong + " -> " + entry.strong });
    } else if (!entry.test && !testFile && !prior.stub && entry.stub) {
      findings.push({ severity:"HOLD", code:"SEMANTIC_STUBBING", file, line,
        message:"Function replaced by a stub: " + name, detail:"nontrivial -> trivial" });
    }
  }
  for (const issue of new Set([before.issue,after.issue])) {
    if (issue) findings.push({ severity:"HOLD", code:"ANALYSIS_INCOMPLETE", file, line:0,
      message:issue, detail:"Review this file manually." });
  }
  return findings;
}
