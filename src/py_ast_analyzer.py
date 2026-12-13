"""Read a batch of UTF-8 source strings on stdin. Never import target modules."""
import ast
import io
import json
import re
import sys
import tokenize


def masked(source):
    lines = source.split("\n")
    try:
        for token in tokenize.generate_tokens(io.StringIO(source).readline):
            if token.type not in (tokenize.STRING, tokenize.COMMENT,
                                  getattr(tokenize, "FSTRING_MIDDLE", -1)):
                continue
            (first, col), (last, end) = token.start, token.end
            marker = " "
            if token.type == tokenize.COMMENT:
                match = re.match(r"#\s*(?:noqa\b|type:\s*ignore\b)", token.string)
                if match:
                    marker = match.group()
            for row in range(first - 1, last):
                left = col if row == first - 1 else 0
                right = end if row == last - 1 else len(lines[row])
                lines[row] = lines[row][:left] + marker.ljust(right-left) + lines[row][right:]
    except (tokenize.TokenError, IndentationError):
        pass
    return lines


def stub(node):
    body = node.body
    if ast.get_docstring(node) is not None:
        body = body[1:]
    if not body:
        return True
    if len(body) != 1:
        return False
    stmt = body[0]
    if isinstance(stmt, ast.Pass):
        return True
    if isinstance(stmt, ast.Expr):
        return isinstance(stmt.value, ast.Constant) and stmt.value.value is Ellipsis
    if isinstance(stmt, ast.Raise):
        exc = stmt.exc.func if isinstance(stmt.exc, ast.Call) else stmt.exc
        return isinstance(exc, ast.Name) and exc.id == "NotImplementedError"
    if isinstance(stmt, ast.Return):
        if stmt.value is None:
            return True
        try:
            ast.literal_eval(stmt.value)
            return True
        except (ValueError, TypeError):
            pass
    return False


class Assertions(ast.NodeVisitor):
    def __init__(self):
        self.total = self.strong = self.weak = 0

    def visit_Assert(self, node):
        self.total += 1
        expr = node.test
        if isinstance(expr, ast.Constant):
            self.weak += 1
        elif isinstance(expr, ast.Compare):
            if (len(expr.ops) == 1 and isinstance(expr.ops[0], ast.IsNot)
                    and isinstance(expr.comparators[0], ast.Constant)
                    and expr.comparators[0].value is None):
                self.weak += 1
            elif ast.dump(expr.left) == ast.dump(expr.comparators[0]) and isinstance(expr.ops[0], ast.Eq):
                self.weak += 1
            else:
                self.strong += 1
        else:
            self.weak += 1

    def visit_Call(self, node):
        name = getattr(node.func, "attr", "")
        if name.startswith("assert") or name in ("raises", "warns"):
            self.total += 1
            if name in ("assertTrue", "assertFalse", "assertIsNotNone"):
                self.weak += 1
            else:
                self.strong += 1
        self.generic_visit(node)

    def visit_FunctionDef(self, node):
        pass

    visit_AsyncFunctionDef = visit_FunctionDef
    visit_ClassDef = visit_FunctionDef


class Definitions(ast.NodeVisitor):
    def __init__(self):
        self.scope = []
        self.entries = []

    def visit_ClassDef(self, node):
        self.scope.append(node.name)
        self.generic_visit(node)
        self.scope.pop()

    def visit_FunctionDef(self, node):
        counter = Assertions()
        for stmt in node.body:
            counter.visit(stmt)
        self.entries.append(dict(name=".".join(self.scope + [node.name]), line=node.lineno,
                                 test=node.name.startswith("test"), stub=stub(node), **vars(counter)))
        self.visit_ClassDef(node)

    visit_AsyncFunctionDef = visit_FunctionDef


def analyze(source):
    lines = masked(source)
    visitor = Definitions()
    try:
        visitor.visit(ast.parse(source))
    except (ValueError, SyntaxError, RecursionError):
        return dict(lines=lines, entries=[], issue="Python syntax unavailable")
    return dict(lines=lines, entries=visitor.entries)


if __name__ == "__main__":
    print(json.dumps([analyze(src) for src in json.load(sys.stdin.buffer)]))
