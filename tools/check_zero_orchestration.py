"""Zero-orchestration check (D-U23). Fails if Tiller's control path calls a model.

    python3 tools/check_zero_orchestration.py --src .      # the source tree
    python3 check_zero_orchestration.py --selftest         # proves the check catches what it claims

Exit 0 = pass, 1 = violation, 2 = usage error. Zero-token: no model is called by this script.

"Control path" = every file under packages/*/src except packages/factory/src/work/claude.ts (the only place allowed to
start an agent session, which is work, not control) and test files. In control-path files it is an error to:
  M1 import a model SDK (same list as tools/lint-boundaries LLM_MODULES, plus a few more);
  M2 name a model HTTP endpoint (api.anthropic.com, /v1/messages, /v1/chat/completions, ...);
  M3 start a model CLI as a process (claude, codex, opencode, gemini, aider, llm) through child_process;
  M4 read a model API key variable (ANTHROPIC_API_KEY, OPENAI_API_KEY, ...).
Tiller's own lint already covers M1 (rule no-model-client). M2 to M4 close the gaps a fetch() or spawn() would leave."""
import argparse
import json
import re
import sys
import tempfile
from pathlib import Path

LLM_IMPORT = re.compile(r"""(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"]((?:@anthropic-ai/[^'"]*)|openai|@google/(?:genai|generative-ai)[^'"]*|@mistralai/[^'"]*|cohere-ai|ollama|@ai-sdk/[^'"]*|ai|langchain[^'"]*|@langchain/[^'"]*|@openrouter/[^'"]*|groq-sdk|together-ai)['"]""", re.M)
LLM_HOST = re.compile(r"api\.anthropic\.com|api\.openai\.com|generativelanguage\.googleapis\.com|api\.deepseek\.com|api\.deepinfra\.com|"
                      r"openrouter\.ai/api|api\.mistral\.ai|api\.groq\.com|bedrock-runtime\.|aiplatform\.googleapis\.com|/v1/messages\b|/v1/chat/completions\b|/v1/responses\b")
MODEL_CLI = re.compile(r"""\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork|execa|\$)\s*\(\s*['"`](?:[^'"`]*/)?(claude|codex|opencode|gemini|aider|llm)['"`\s]""")
KEY_VAR = re.compile(r"\b(ANTHROPIC_API_KEY|OPENAI_API_KEY|DEEPSEEK_API_KEY|DEEPINFRA_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY|OPENROUTER_API_KEY|MISTRAL_API_KEY|CLAUDE_CODE_OAUTH_TOKEN)\b")
# Billing reads (T-055): the service readouts may name a vendor's balance and billing endpoints, never a chat or
# completion endpoint. Allowed only in the one file that reads them; the host stays banned everywhere else.
BILLING_READ = re.compile(r"api\.deepseek\.com/user/balance\b|api\.deepinfra\.com/payment/(?:checklist|usage|key-limits)\b")
BILLING_FILE = "packages/factory/src/outside/services.ts"
# The one file that builds the command line of an agent session.
DRIVE_FILE = "packages/factory/src/work/claude.ts"


def strip_comments(text):
    text = re.sub(r"/\*[\s\S]*?\*/", lambda m: re.sub(r"[^\n]", " ", m.group(0)), text)
    return re.sub(r"(^|[^:'\"`\\])//.*$", r"\1", text, flags=re.M)


def is_control(rel):
    p = rel.split("/")
    if len(p) < 3 or p[0] != "packages" or "node_modules" in p or rel == DRIVE_FILE:
        return False
    if re.search(r"\.(test|spec)\.[cm]?[jt]sx?$", rel) or "test" in p or "testing" in p or "fixtures" in p:
        return False
    return bool(re.search(r"\.[cm]?[jt]sx?$", rel))


def check_text(rel, text):
    out = []
    code = strip_comments(text)
    if rel == BILLING_FILE:
        code = BILLING_READ.sub(lambda m: " " * len(m.group(0)), code)
    for rule, rx in (("M1 model SDK import", LLM_IMPORT), ("M2 model endpoint", LLM_HOST), ("M3 model CLI process", MODEL_CLI), ("M4 model API key", KEY_VAR)):
        for m in rx.finditer(code):
            out.append({"file": rel, "line": code.count("\n", 0, m.start()) + 1, "rule": rule, "match": m.group(0)[:80]})
    return out


def check_src(root):
    root = Path(root)
    viol, n = [], 0
    for p in sorted((root / "packages").rglob("*")):
        if not p.is_file():
            continue
        rel = p.relative_to(root).as_posix()
        if not is_control(rel):
            continue
        n += 1
        viol += check_text(rel, p.read_text(encoding="utf-8", errors="replace"))
    return {"files_checked": n, "violations": viol}


def selftest():
    ok = True
    with tempfile.TemporaryDirectory() as d:
        root = Path(d)
        files = {
            "packages/factory/src/state/a.ts": ("import Anthropic from '@anthropic-ai/sdk';", "M1"),
            "packages/factory/src/front/b.ts": ("await fetch('https://api.anthropic.com/v1/messages', {});", "M2"),
            "packages/factory/src/effects/c.ts": ("import { spawn } from 'node:child_process';\nspawn('claude', ['-p', 'x']);", "M3"),
            "packages/factory/src/jobs/d.ts": ("const k = process.env.OPENAI_API_KEY;", "M4"),
            "packages/factory/src/outside/services.ts": ("const a = 'https://api.deepinfra.com/payment/checklist'; const b = 'https://api.deepseek.com/user/balance';", None),
            "packages/factory/src/outside/chat.ts": ("const a = 'https://api.deepseek.com/v1/chat/completions';", "M2"),
            "packages/factory/src/outside/net.ts": ("const a = 'https://api.deepseek.com/user/balance';", "M2"),
            "packages/factory/src/work/claude.ts": ("export const CLI_CREDENTIAL_ENV = ['ANTHROPIC_API_KEY'];", None),
            "packages/factory/src/effects/units.ts": ("const k = 'ANTHROPIC_API_KEY';", "M4"),
            "packages/factory/src/state/f.test.ts": ("import A from '@anthropic-ai/sdk';", None),
            "packages/factory/src/state/g.ts": ("// spawn('claude') in a comment\nexport const x = 'claude is a word';", None),
        }
        for rel, (txt, _) in files.items():
            p = root / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(txt)
        res = check_src(root)
        got = {v["file"]: v["rule"][:2] for v in res["violations"]}
        for rel, (_, want) in files.items():
            if got.get(rel) != want:
                print("SELFTEST FAIL", rel, "want", want, "got", got.get(rel))
                ok = False
    print("selftest", "PASS" if ok else "FAIL")
    return ok


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src")
    ap.add_argument("--selftest", action="store_true")
    a = ap.parse_args()
    if a.selftest:
        sys.exit(0 if selftest() else 1)
    if not a.src:
        ap.print_usage()
        sys.exit(2)
    r = check_src(a.src)
    print(json.dumps(r, indent=1))
    print("FAIL" if r["violations"] else "PASS")
    sys.exit(1 if r["violations"] else 0)


if __name__ == "__main__":
    main()
