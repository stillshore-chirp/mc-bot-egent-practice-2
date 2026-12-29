"""Local incremental reader for project sources. Index syntax, never execute the file."""
import ast
from contextlib import closing
from difflib import SequenceMatcher
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys

if __package__:
    from .evaluation_codex import PrivateParser
    from .evaluation_checkpoints import record_activity
else:
    from evaluation_codex import PrivateParser
    from evaluation_checkpoints import record_activity

# Use the compiler already pinned by the project. Names are syntactic, not type resolution.
INDEX = r"""
import ts from 'typescript';
import fs from 'node:fs';
function scan(name,text,queue) {
  const file=ts.createSourceFile(name,text,ts.ScriptTarget.Latest,true);
  if(file.parseDiagnostics.length) process.exit(2);
  if(queue) for(const node of file.statements) {
    if(!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue;
    const clause=node.importClause ?? node.exportClause;
    const bindings=clause?.namedBindings ?? clause;
    if(node.isTypeOnly || clause?.isTypeOnly ||
       (!clause?.name && bindings?.elements?.every(item=>item.isTypeOnly))) continue;
    const match=node.moduleSpecifier?.text?.match(/^\.\/(provision-[a-z0-9-]+)\.js$/u);
    if(match) queue.add(match[1]+'.ts');
  }
  const functions=[], calls=[];
  const line=p=>file.getLineAndCharacterOfPosition(p).line+1;
  function walk(node,owner) {
   if (ts.isFunctionLike(node) && node.body) {
     const id=node.name || (ts.isVariableDeclaration(node.parent) ? node.parent.name : undefined);
     if (id && ts.isIdentifier(id)) {
       owner=id.text;
       functions.push([owner,line(node.getStart(file)),line(node.getEnd())]);
     }
   }
   if (ts.isCallExpression(node)) {
     const target=node.expression;
     const id=ts.isPropertyAccessExpression(target) ? target.name : target;
     if(ts.isIdentifier(id)) calls.push([owner,id.text,line(node.getStart(file))]);
   }
   ts.forEachChild(node,n=>walk(n,owner));
  }
  walk(file,'<module>');
  return [functions,calls];
}
const input=fs.readFileSync(0,'utf8');
if(process.argv[1]==='decisions') {
  const files=JSON.parse(input);
  const queue=new Set(['provision.ts']), calls=[];
  const utf8=new TextDecoder('utf-8',{fatal:true});
  for(const name of queue) {
    if(!files[name]) process.exit(2);
    const text=utf8.decode(fs.readFileSync(files[name]));
    if(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(text)) process.exit(2);
    for(const [owner,target,line] of scan(name,text,queue)[1])
      calls.push([owner,target,`src/control/${name}:${line}`]);
  }
  console.log(JSON.stringify(calls));
} else console.log(JSON.stringify(scan('input.ts',input)));
"""


def typescript(text, *args):
    result = subprocess.run(["node", "--input-type=module", "-e", INDEX, *args],
                            input=text, text=True, capture_output=True, check=True,
                            cwd=Path(__file__).resolve().parents[1], timeout=15)
    return json.loads(result.stdout)


def provision_calls(path):
    if Path(path).as_posix() != "src/control/provision.ts":
        raise ValueError
    root = repository_file(path)
    files = {root.name: str(root.resolve())}
    # Only approved local paths can be opened by the syntax walker. Missing
    # or rejected imports fail the scan, unused siblings are never parsed.
    for candidate in root.parent.glob("provision-*.ts"):
        try:
            files[candidate.name] = str(repository_file(candidate).resolve())
        except ValueError:
            continue
    return typescript(json.dumps(files), "decisions")


def index(text, suffix):
    if suffix == ".ts":
        return typescript(text)
    functions, calls = [], []

    def walk(node, owner):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            owner = node.name
            functions.append([owner, min([node.lineno]+[d.lineno for d in node.decorator_list]),
                              node.end_lineno])
        if isinstance(node, ast.Call):
            name = getattr(node.func, "id", getattr(node.func, "attr", None))
            if name:
                calls.append([owner, name, node.lineno])
        for child in ast.iter_child_nodes(node):
            walk(child, owner)

    walk(ast.parse(text), "<module>")
    return functions, calls


# Direct call sites in Provisioner. A missing edge means the guide needs review.
DECISIONS = (
    ("調達", "shortages", "grow", "ripeBerries", "resolveMaterial"),
    ("採掘", "quarryStands", "dig", "oreTier", "branchStep"),
    ("装備", "findInventoryEquipmentUpgrade", "tool"),
    ("収納", "take", "allocate"),
    ("修繕", "repairStep", "canPatch"),
    ("照明", "lightStep", "canLight"),
    ("帰宅", "retreat", "retrace", "shelterLeg"),
    ("探索", "plan", "recordResult"),
    ("再計画", "replan", "fieldExit"),
    ("共通", "candidatePolicy", "allowed"),
    ("実行", "execute", "run"),
)


def decisions(calls):
    sites = {}
    for owner, name, line in calls:
        if name in {"execute", "run", "recordResult"} and owner != "run":
            raise ValueError
        sites.setdefault(name, []).append(line)
    result = []
    for domain, *targets in DECISIONS:
        entries = [name + "@" + ",".join(map(str, sites[name])) for name in targets]
        result.append(" ".join([domain, *entries]))
    return "\n".join(result) + "\n"


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def correlate(previous, fingerprints):
    prior = previous.get("lines", [])
    known = set(previous.get("known", []))
    if prior == fingerprints:
        return known, []
    mapped, changes = set(), []
    for kind, a, b, c, d in SequenceMatcher(None, prior, fingerprints).get_opcodes():
        if kind == "equal":
            mapped.update(c+i-a for i in range(a, b) if i in known)
        elif prior:
            changes.append((kind, a, b, c, d))
    return mapped, changes


def render(text, previous, first=1, last=None, limit=4000, full=False, resume=False):
    lines = text.splitlines(keepends=True)
    fingerprints = list(map(digest, lines))
    known, changes = correlate(previous, fingerprints)
    if resume:
        if changes or previous.get("next") is None:
            raise ValueError
        first, last, full = previous["next"]
    last = len(lines) if last is None else last
    if not lines and first == 1 and last == 0 and not resume:
        if changes:
            return "deleted all lines\n", dict(lines=[], known=[], next=None), dict(deleted=len(previous["lines"]), rendered=18)
        return "empty\n", dict(lines=[], known=[], next=None), dict(empty=1, rendered=6)
    if not 1 <= first <= last <= len(lines) or limit < 1:
        raise ValueError
    messages = []
    relevant = [(kind,a,b,c,d) for kind,a,b,c,d in changes
                if (first-1 <= c <= last if c == d else c < last and d >= first)]
    if changes and len(relevant) != len(changes):
        messages.append(f"other edits: {len(changes)-len(relevant)}")
    if relevant:
        messages.append("edits " + ", ".join(
            f"{kind} old[{a+1},{b+1}) new[{c+1},{d+1})" for kind, a, b, c, d in relevant[:8]))
        if len(relevant) > 8:
            messages.append(f"additional edits: {len(relevant)-8}")
    body, sent, repeated, continuation = [], set(), 0, None
    characters = 0
    for i in range(first-1, last):
        if i in known and not full:
            continue
        if sent and characters + len(lines[i]) > limit:
            continuation = [i+1, last, full]
            break
        repeated += i in known
        sent.add(i)
        characters += len(lines[i])
        if i-1 not in sent:
            if body and not body[-1].endswith("\n"):
                body.append("\n")
            body.append(f"@@ {i+1} @@\n")
        body.append(lines[i])
    if not body and not relevant:
        messages.append("unchanged")
    if continuation:
        messages.append(f"next {continuation[0]}..{last}")
    output = "".join(m+"\n" for m in messages)+"".join(body)
    # Preserve the continuation across a smaller, unrelated read.
    if not continuation and not resume and not changes and previous.get("next"):
        prior = previous["next"]
        if prior[2] or not set(range(prior[0]-1, prior[1])).issubset(known | sent):
            continuation = prior
    state = dict(lines=fingerprints, known=sorted(known | sent), next=continuation)
    metrics = dict(requested=0 if resume else last-first+1, sent=len(sent), repeated=repeated,
                   known=0 if resume else len(known.intersection(range(first-1,last))),
                   baseline=sum(map(len, lines[first-1:last])) if not resume else 0, content=characters,
                   rendered=len(output), full=int(full), resume=int(resume), pending=int(bool(continuation)))
    return output, state, metrics


def repository_file(value):
    path = Path(value)
    if (not path.parts or any(p.startswith(".") for p in path.parts)
            or path.parts[0] not in {"src", "scripts", "tests"}
            or path.suffix not in {".ts", ".py"} or ".." in path.parts
            or path.resolve() != Path.cwd().resolve() / path or not path.is_file()
            or path.stat().st_nlink != 1 or path.stat().st_size > 2_000_000):
        raise ValueError
    return path


def open_db():
    folder = Path("data/evaluation/source-reads")
    if folder.resolve() != Path.cwd().resolve() / folder:
        raise ValueError
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    if folder.stat().st_mode & 0o077 or folder.stat().st_uid != os.getuid():
        raise ValueError
    identity = os.environ.get("CODEX_THREAD_ID")
    if not identity or os.environ.get("CI"):
        raise ValueError
    path = folder / (digest(identity)+".sqlite")
    if path.is_symlink() or (path.exists() and path.stat().st_nlink != 1):
        raise ValueError
    db = sqlite3.connect(path, timeout=5)
    db.execute("CREATE TABLE IF NOT EXISTS state(file TEXT PRIMARY KEY, value TEXT)")
    db.execute("CREATE TABLE IF NOT EXISTS activity(id INTEGER PRIMARY KEY, file TEXT, data TEXT)")
    return db


def read(db, args):
    path = repository_file(args.path)
    key = digest(str(path))
    if args.decisions:
        if args.full:
            raise ValueError
        return decisions(provision_calls(path)), None, key
    text = path.read_bytes().decode()
    if re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", text):
        raise ValueError
    row = db.execute("SELECT value FROM state WHERE file=?", (key,)).fetchone()
    previous = json.loads(row[0]) if row else {}
    first, last = 1, None
    if args.index or args.symbol or args.calls:
        functions, calls = index(text, path.suffix)
        if args.index:
            return "".join(f"{a}-{b} {name}\n" for name,a,b in functions), None, key
        if args.calls:
            related = {}
            for owner, target, line in calls:
                if args.calls in (owner, target):
                    related.setdefault((owner, target), set()).add(line)
            links = [f"{owner}->{target} "+",".join(map(str, sorted(rows)))
                     for (owner, target), rows in related.items()]
            return "\n".join(links or ["no direct call found"])+"\n", None, key
        matches = [(a,b) for name,a,b in functions if name == args.symbol]
        if len(matches) != 1:
            raise ValueError
        first, last = matches[0]
    elif args.lines:
        first, last = args.lines
    output, state, stats = render(text, previous, first, last, args.limit, args.full, args.next)
    return output, (state,stats), key


def main():
    parser = PrivateParser()
    parser.add_argument("path", nargs="?")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--symbol")
    mode.add_argument("--calls")
    mode.add_argument("--index", action="store_true")
    mode.add_argument("--lines", nargs=2, type=int)
    mode.add_argument("--next", action="store_true")
    mode.add_argument("--decisions", action="store_true")
    mode.add_argument("--stats", action="store_true")
    parser.add_argument("--limit", type=int, default=4000)
    parser.add_argument("--full", action="store_true")
    args = parser.parse_args()
    try:
        with closing(open_db()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            if args.stats:
                if args.path or args.full:
                    raise ValueError
                rows = db.execute("SELECT data FROM activity ORDER BY id")
                counts = {}
                for data, in rows:
                    for name, value in json.loads(data).items():
                        counts[name] = counts.get(name, 0)+value
                print(json.dumps(counts, sort_keys=True))
                return
            if not args.path or (args.full and (args.next or args.index or args.calls)):
                raise ValueError
            output, change, key = read(db, args)
            sys.stdout.write(output)
            sys.stdout.flush()
            if change:
                state, stats = change
                db.execute("INSERT OR REPLACE INTO state VALUES (?,?)", (key, json.dumps(state)))
                stats["reads"] = 1
            else:
                stats = {"lookups": 1, "lookup_chars": len(output)}
            db.execute("INSERT INTO activity(file,data) VALUES (?,?)", (key, json.dumps(stats)))
        if change:
            record_activity(read_lines=stats["sent"], reread_lines=stats["repeated"],
                            pending_reads=stats["pending"])
    except (ValueError, OSError, TypeError, SyntaxError, sqlite3.Error, subprocess.SubprocessError,
            KeyError, RecursionError, OverflowError):
        sys.exit("Source unavailable or changed. Check path and range, or use --index and --full.")


if __name__ == "__main__":
    main()
