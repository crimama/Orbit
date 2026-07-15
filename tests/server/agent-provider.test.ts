import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDockerExecArgs,
  buildRemoteDockerCommand,
  getAgentProvider,
} from "../../src/server/agents/agentProvider";

test("terminal provider delegates local startup to the default shell", () => {
  assert.equal(getAgentProvider("terminal").buildLocalCommand({}), null);
});

test("codex provider builds a login-shell command with a safe fallback", () => {
  const command = getAgentProvider("codex").buildLocalCommand({});

  assert.notEqual(command, null);
  assert.equal(command?.args[0], "-lic");
  assert.match(command?.args[1] ?? "", /command -v 'codex'/);
  assert.match(command?.args[1] ?? "", /codex exited with status/);
});

test("claude provider preserves resume and permission options", () => {
  const command = getAgentProvider("claude-code").buildLocalCommand({
    resumeSessionRef: "resume ref",
    dangerouslySkipPermissions: true,
  });

  assert.match(command?.args[1] ?? "", /'--resume' 'resume ref'/);
  assert.match(command?.args[1] ?? "", /--dangerously-skip-permissions/);
});

test("remote terminal startup safely changes directory without launching an agent", () => {
  const command = getAgentProvider("terminal").buildRemoteCommand(
    "/tmp/project path",
    {},
  );

  assert.match(command, /cd '\/tmp\/project path'/);
  assert.match(command, /stty echo/);
  assert.doesNotMatch(command, /claude|codex|opencode/);
});

test("docker launch helpers keep container and inner commands as argv", () => {
  const args = buildDockerExecArgs(
    "orbit-container",
    "/workspace",
    "opencode",
    {},
  );

  assert.deepEqual(args.slice(0, 5), [
    "exec",
    "-it",
    "orbit-container",
    "/bin/bash",
    "-ilc",
  ]);
  assert.match(args[5] ?? "", /opencode/);
  assert.match(
    buildRemoteDockerCommand("orbit-container", "/workspace", "codex", {}),
    /^docker exec -it 'orbit-container'/,
  );
});

test("unknown agent providers are rejected", () => {
  assert.throws(() => getAgentProvider("unknown"), /Unsupported agent type/);
});
