# Agent hook: no agent without a card

`scripts/agent-hook.sh` refuses an `Agent` call whose task name does not begin with a card of the factory (`REQ-12 fix the list`). Reviewers, verifiers, helpers of agents: all the same. It reads `log.db` of the factory and asks no model.

Tiller then reads the card from the same name, which Claude Code keeps beside the agent's transcript (`agent-<id>.meta.json`, `outside/usage.ts`). Nothing else is stored.

Not covered: agents of the `Workflow` tool, and sessions started outside the folder whose settings hold the hook.

## Install

In the project settings of the coordinator (`.claude/settings.local.json` of the folder it runs in). `HOOK` is `/ABS/tiller/scripts/agent-hook.sh /ABS/HOME/factories/ID/agent-hook`:

```json
{ "hooks": { "PreToolUse": [{ "matcher": "Agent|Task", "hooks": [{ "type": "command", "command": "HOOK", "timeout": 5 }] }] } }
```
