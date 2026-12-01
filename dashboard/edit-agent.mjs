import {spawn, spawnSync} from 'node:child_process';
import {createInterface} from 'node:readline';

const claudeTools = 'Read,Edit,Write,Glob,Grep,Skill,Bash(npm run *),Bash(node *),Bash(python3 *),Bash(cp *),Bash(ls *),Bash(ffprobe *)';

function claudeProgress(event, say) {
  for (const part of event.type === 'assistant' ? event.message?.content ?? [] : []) {
    if (part.type === 'text' && part.text.trim()) say(part.text.trim());
    else if (part.type === 'tool_use') say(`→ ${part.input?.command ?? `${part.name} ${part.input?.file_path ?? ''}`.trim()}`);
  }
  if (event.type === 'result' && event.is_error) say(`Error: ${event.result ?? event.subtype}`);
}

function codexProgress(event, say) {
  const {item, type} = event;
  if (type === 'item.started' && item?.type === 'command_execution') say(`→ ${item.command}`);
  if (type === 'item.completed' && item?.type === 'agent_message' && item.text?.trim()) say(item.text.trim());
  if (type === 'error' || type === 'turn.failed') say(`Error: ${event.error?.message ?? event.message ?? 'The edit failed.'}`);
}

/** Run the same review request using the configured local agent and its credentials. */
export function editAgent(env = process.env) {
  const provider = env.CONTENTSKILLS_EDIT_AGENT || 'claude';
  const model = env.CONTENTSKILLS_EDIT_MODEL ? ['--model', env.CONTENTSKILLS_EDIT_MODEL] : [];
  const runners = new Map([
    ['claude', {
      name: 'Claude Code', bin: env.CLAUDE_BIN || 'claude', progress: claudeProgress,
      args: prompt => ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits', '--allowedTools', claudeTools, ...model],
    }],
    ['codex', {
      name: 'Codex', bin: env.CODEX_BIN || 'codex', progress: codexProgress,
      args: () => ['--ask-for-approval', 'never', 'exec', '--json', '--ephemeral', '--sandbox', 'workspace-write', ...model, '-'],
    }],
  ]);
  const runner = runners.get(provider);
  if (!runner) throw Error('CONTENTSKILLS_EDIT_AGENT must be claude or codex.');

  return {
    name: runner.name,
    available: () => spawnSync(runner.bin, ['--version'], {timeout: 10000}).status === 0,
    start(prompt, cwd, say) {
      const pipePrompt = provider === 'codex';
      const child = spawn(runner.bin, runner.args(prompt), {cwd, stdio: [pipePrompt ? 'pipe' : 'ignore', 'pipe', 'pipe']});
      if (pipePrompt) {
        child.stdin.on('error', error => { if (error.code !== 'EPIPE') say(error.message); });
        child.stdin.end(prompt);
      }
      createInterface({input: child.stdout}).on('line', line => {
        let event;
        try { event = JSON.parse(line); } catch { return; }
        runner.progress(event, say);
      });
      child.stderr.on('data', chunk => { const line = String(chunk).trim(); if (line) say(line); });
      child.on('error', error => say(`Could not start ${runner.name}: ${error.message}`));
      return child;
    },
  };
}
