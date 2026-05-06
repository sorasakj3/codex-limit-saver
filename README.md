# Codex Limit Saver

Scan local Codex habits and generate smaller, cheaper task prompts.

This CLI looks for the stuff that quietly burns usage: a frontier model as the default, high reasoning effort on every task, broad session titles, too many enabled tools, and prompts that ask Codex to discover, design, patch, and verify in one swing.

## Usage

```sh
npm start
npm start -- "fix mobile nav overlap" --stdout
node ./bin/codex-limit-saver.js --task "add a --json flag" --json --stdout
```

By default it writes `LIMIT_SAVER.md`. JSON mode writes `limit-saver.json`.

## What It Scans

- `~/.codex/config.toml`
- `~/.codex/session_index.jsonl` session titles only

It deliberately skips:

- `auth.json`
- full session transcripts
- SQLite logs
- generated images

## What It Generates

- Findings about expensive defaults and broad habits
- Practical recommendations
- Suggested cheap / everyday / hard-problem profiles
- A scout / patch / verify prompt pack
- A one-shot small task prompt

It also adds a deliberately blunt warning: fast mode is not free mode. The goal is to make cost visible before a fuzzy task turns into a long wandering session.

## Example Prompt Pack

```text
Scout only. Goal: add a --json flag

Inspect the smallest likely set of files. Do not edit. Return:
- likely files
- current behavior
- smallest implementation plan
- risks or unknowns
- exact verification command
```

## Development

```sh
npm test
```
