#!/usr/bin/env python3
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import tempfile
import time

COOLDOWN = 300


def option(args, name, default=None):
    return args[args.index(name) + 1] if name in args else default


def limited(p):
    error = p.returncode != 0
    diagnostic = p.stderr or ''
    try:
        envelope = json.loads(p.stdout)
        if isinstance(envelope, dict) and envelope.get('is_error'):
            error = True
            diagnostic += json.dumps(envelope)
    except (ValueError, TypeError):
        pass
    if not error:
        return False
    return bool(re.search(r'rate_limit|usage_limit|insufficient_quota|429 too many requests|'
                          r'''(?:\bhttp(?:/[\d.]+)?|(?:\b|_)status(?:[ _]?code)?["']?\s*[:=]?|(?:\b|_)code["']?\s*[:=]|\berror:?)\s*429\b|'''
                          r"(?:you.ve hit|reached|exceeded) (?:your |the )?(?:weekly |daily |usage |rate )?limit|"
                          r'usage limit (?:reached|exceeded)', diagnostic, re.I))


def toml(value):
    if isinstance(value, dict):
        return '{' + ', '.join(json.dumps(k) + '=' + toml(v) for k, v in value.items()) + '}'
    if isinstance(value, list):
        return '[' + ', '.join(toml(v) for v in value) + ']'
    return json.dumps(value)


def codex_command(args, directory):
    command = ['codex', 'exec', '--ignore-user-config', '--ephemeral', '--skip-git-repo-check',
               '--sandbox', 'read-only', '--color', 'never', '--json',
               '--output-last-message', str(Path(directory) / 'answer.txt')]
    config = {
        'forced_login_method': 'chatgpt', 'approval_policy': 'never',
        'features.shell_tool': False, 'features.view_image': False,
        'agents.enabled': False, 'features.multi_agent': False,
        'web_search': 'disabled', 'project_doc_max_bytes': 0,
        'model_reasoning_effort': 'low',
    }
    model = os.environ.get('THOTH_CODEX_MODEL')
    if model:
        command += ['--model', model]
    schema = option(args, '--json-schema')
    if schema:
        def strict(value):
            if isinstance(value, dict):
                for child in list(value.values()):
                    strict(child)
                if value.get('type') == 'object':
                    value['additionalProperties'] = False
                    value['required'] = list(value.get('properties', {}))
            elif isinstance(value, list):
                for child in value:
                    strict(child)
        parsed = json.loads(schema)
        strict(parsed)
        schema_file = Path(directory) / 'schema.json'
        schema_file.write_text(json.dumps(parsed), encoding='utf-8')
        command += ['--output-schema', str(schema_file)]
    raw_mcp = option(args, '--mcp-config', '{"mcpServers":{}}')
    mcp = json.loads(raw_mcp if raw_mcp.lstrip().startswith('{') else Path(raw_mcp).read_text())
    allowed = option(args, '--allowedTools', '').split(',')
    servers = {}
    for name, server in mcp.get('mcpServers', {}).items():
        prefix = 'mcp__' + name + '__'
        tools = [tool[len(prefix):] for tool in allowed if tool.startswith(prefix)]
        if tools:
            servers[name] = {**server, 'enabled_tools': tools,
                             'tools': {tool: {'approval_mode': 'approve'} for tool in tools},
                             'env_vars': ['CC_BRAIN_URL', 'CC_BRAIN_DIR', 'CC_PANEL_HOME', 'CC_BRAIN_TOKEN']}
    config['mcp_servers'] = servers
    for key, value in config.items():
        command += ['-c', key + '=' + toml(value)]
    command += ['-']
    return command


def invoke(provider, args, cwd, timeout):
    env = dict(os.environ, CC_PANEL_NO_BRAIN='1')
    for key in ('ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY'):
        env.pop(key, None)
    env.pop('CLAUDECODE', None)
    if provider == 'claude':
        return subprocess.run([os.environ.get('THOTH_AI_CLAUDE') or 'claude', *args], cwd=cwd, env=env, capture_output=True,
                              text=True, timeout=timeout)
    with tempfile.TemporaryDirectory(prefix='thoth-ai-') as directory:
        command = codex_command(args, directory)
        p = subprocess.run(command, input=option(args, '-p', ''), cwd=cwd, env=env,
                           capture_output=True, text=True, timeout=timeout)
        if p.returncode != 0:
            diagnostics = []
            for line in p.stdout.splitlines():
                try:
                    event = json.loads(line)
                    if event.get('type') in ('error', 'turn.failed'):
                        diagnostics.append(json.dumps(event))
                except ValueError:
                    pass
            p.stderr += '\n'.join(diagnostics)
            return p
        result = (Path(directory) / 'answer.txt').read_text(encoding='utf-8')
        envelope = {'result': result, 'provider': 'codex'}
        if option(args, '--json-schema'):
            envelope['structured_output'] = json.loads(result)
        return subprocess.CompletedProcess(command, 0, json.dumps(envelope), '')


def run(args, *, cwd=None, state_dir=None, timeout=45, runner=invoke, clock=time.time):
    order = os.environ.get('THOTH_AI_PROVIDERS', 'claude,codex').split(',')
    if not order or len(set(order)) != len(order) or any(p not in ('claude', 'codex') for p in order):
        raise ValueError('THOTH_AI_PROVIDERS must list claude and/or codex once each')
    root = Path(state_dir or os.environ.get('CC_PANEL_HOME') or
                os.environ.get('CC_BRAIN_DIR') or Path.home() / '.config' / 'cc-brain')
    root.mkdir(parents=True, exist_ok=True)
    started = clock()
    errors = []
    with sqlite3.connect(root / 'subscriptions.sqlite', timeout=1) as db:
        db.execute('CREATE TABLE IF NOT EXISTS cooldown (provider TEXT PRIMARY KEY, until REAL)')
        for provider in order:
            row = db.execute('SELECT until FROM cooldown WHERE provider=?', (provider,)).fetchone()
            if row and row[0] > clock():
                errors.append(provider + ': quota cooldown')
                continue
            remaining = timeout - (clock() - started)
            if remaining <= 0:
                raise subprocess.TimeoutExpired('subscription call', timeout)
            try:
                p = runner(provider, args, cwd, remaining)
            except FileNotFoundError:
                errors.append(provider + ': CLI not installed')
                continue
            if limited(p):
                db.execute('INSERT OR REPLACE INTO cooldown VALUES (?, ?)', (provider, clock() + COOLDOWN))
                db.commit()
                errors.append(provider + ': subscription limit reached')
                print('thoth-ai: ' + errors[-1] + '; trying next subscription', file=sys.stderr)
                continue
            return p
    return subprocess.CompletedProcess([], 1, '', 'No usable AI subscription: ' + '; '.join(errors))


if __name__ == '__main__':
    args = sys.argv[1:]
    if args[:1] == ['--']:
        args = args[1:]
    try:
        result = run(args, timeout=float(os.environ.get('THOTH_AI_TIMEOUT', '45')))
        sys.stdout.write(result.stdout)
        sys.stderr.write(result.stderr)
        sys.exit(result.returncode)
    except (OSError, ValueError, subprocess.TimeoutExpired) as error:
        print('thoth-ai: ' + type(error).__name__, file=sys.stderr)
        sys.exit(1)
